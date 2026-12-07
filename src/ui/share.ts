/**
 * Sharing a result: the card preview with its buttons, and the share itself.
 *
 * "Share your result" (or a tap on the card) sends the card image and the
 * message together through the Web Share API where the browser can share
 * files (Android's Chrome and Samsung Internet, iOS Safari, most desktop
 * browsers on Windows and macOS). Where it can't, it shares the message
 * alone (or copies it, without the Web Share API) and offers "Save image"
 * to download the card. "Copy text" always copies the message. Every
 * outcome is said in the status line beside the buttons; only a share the
 * player cancels says nothing.
 *
 * The card is drawn before it is needed (ui/scoreCard.ts), because browsers
 * only let a page share straight after a tap: a share that first had to
 * draw the card could be refused.
 */
import type { CardData } from '../game/scoreCard';
import { copyText, h } from './dom';
import type { RenderedCard } from './scoreCard';

/** The parts of `navigator` a share needs (a stand-in in tests). */
export interface ShareNavigator {
  share?: (data: ShareData) => Promise<void>;
  canShare?: (data?: ShareData) => boolean;
}

export type ShareOutcome =
  /** The image and message went to the share sheet. */
  | 'shared'
  /** The message alone went to the share sheet (the image couldn't). */
  | 'shared-text'
  /** The message was copied (no share sheet). */
  | 'copied'
  /** The player closed the share sheet. */
  | 'cancelled'
  /** Neither sharing nor copying worked. */
  | 'failed';

/** Whether this browser can share the card's image. */
export function canShareFiles(nav: ShareNavigator, file: File | null): boolean {
  if (!file || typeof nav.share !== 'function' || typeof nav.canShare !== 'function') return false;
  try {
    return nav.canShare({ files: [file] });
  } catch {
    return false;
  }
}

const cancelled = (err: unknown) => (err as { name?: string } | null)?.name === 'AbortError';

/**
 * Shares the card and message, falling back to the message alone and then
 * to copying it. Never throws.
 */
export async function shareResult(o: {
  nav: ShareNavigator;
  text: string;
  file: File | null;
  copy: (text: string) => Promise<boolean>;
}): Promise<ShareOutcome> {
  const { nav, text, file } = o;
  if (canShareFiles(nav, file)) {
    try {
      await nav.share!({ files: [file!], text });
      return 'shared';
    } catch (err) {
      if (cancelled(err)) return 'cancelled';
      // Refused (say, the tap's permission ran out): try the message alone.
    }
  }
  if (typeof nav.share === 'function') {
    try {
      await nav.share({ text });
      return 'shared-text';
    } catch (err) {
      if (cancelled(err)) return 'cancelled';
    }
  }
  return (await o.copy(text)) ? 'copied' : 'failed';
}

/** The status line for an outcome. */
export function outcomeMessage(outcome: ShareOutcome, hasImage: boolean): string {
  const save = hasImage ? ' Save the image to send your card too.' : '';
  switch (outcome) {
    case 'shared':
      return 'Shared!';
    case 'shared-text':
      return `Shared!${save}`;
    case 'copied':
      return `Copied!${save}`;
    case 'cancelled':
      return '';
    case 'failed':
      return 'Couldn’t share or copy. Here it is to copy by hand:';
  }
}

/** Downloads the card as a PNG. */
export function saveImage(card: RenderedCard): void {
  const a = h('a', { href: card.url, download: card.file.name, style: 'display:none' });
  document.body.append(a);
  a.click();
  a.remove();
}

export interface ShareCardOptions {
  /** "hero": the end screen's centrepiece; "compact": smaller, elsewhere. */
  size: 'hero' | 'compact';
  /** Drops the card in like a stamped certificate (not with reduced motion). */
  animate: boolean;
  /** The share button's label. */
  shareLabel: string;
  /** The message sent with the card, as it stands now. */
  message: () => string;
  /** What a screen reader hears for the card. */
  describe: () => string;
  /** Defaults to the real navigator. */
  nav?: ShareNavigator;
  /** Defaults to the clipboard. */
  copy?: (text: string) => Promise<boolean>;
  /** Called after each share or copy, with how it went. */
  onOutcome?: (outcome: ShareOutcome | 'saved') => void;
}

/**
 * The card's preview (tap it to share), "Share your result", "Copy text",
 * "Save image" where the image can't be shared, and a status line.
 */
export class ShareCard {
  readonly element: HTMLElement;
  readonly shareButton: HTMLButtonElement;
  private readonly preview: HTMLElement;
  private readonly image: HTMLImageElement;
  private readonly saveButton: HTMLButtonElement;
  private readonly status: HTMLElement;
  private card: RenderedCard | null = null;
  private pending: Promise<RenderedCard | null> | null = null;
  private token = 0;
  private statusTimer = 0;
  private busy = false;

  constructor(private readonly o: ShareCardOptions) {
    this.image = h('img', { class: 'card-image', alt: '', width: '1080', height: '1350', hidden: true });
    this.preview = h(
      'div',
      {
        class: `card-preview${o.animate ? ' card-drop' : ''}`,
        role: 'button',
        tabindex: '0',
        'aria-label': `${o.describe()}. Share it.`,
        onclick: () => void this.share(),
        onkeydown: (e: KeyboardEvent) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            void this.share();
          }
        },
      },
      h('span', { class: 'card-engraving', 'aria-hidden': 'true' }, 'Engraving your card…'),
      this.image,
    );
    this.shareButton = h('button', { class: 'ink-button big card-share', type: 'button', onclick: () => void this.share() }, o.shareLabel);
    const copy = h('button', { class: 'ink-button subtle card-copy', type: 'button', onclick: () => void this.copy() }, 'Copy text');
    this.saveButton = h('button', { class: 'ink-button subtle card-save', type: 'button', hidden: true, onclick: () => this.save() }, 'Save image');
    this.status = h('p', { class: 'share-status', role: 'status' });
    this.element = h(
      'section',
      { class: `share-card share-card-${o.size}`, 'aria-label': 'Your score card' },
      this.preview,
      h('div', { class: 'card-actions' }, this.shareButton, h('span', { class: 'card-more' }, copy, this.saveButton)),
      this.status,
    );
  }

  private get nav(): ShareNavigator {
    return this.o.nav ?? (navigator as ShareNavigator);
  }

  /** The card to show and share; until it arrives, the last one (or a placeholder) stays. */
  setCard(card: Promise<RenderedCard | null>): void {
    const token = ++this.token;
    this.pending = card;
    void card.then((c) => {
      if (token !== this.token) return;
      this.pending = null;
      this.show(c);
    });
  }

  private show(card: RenderedCard | null): void {
    this.card = card;
    if (!card) {
      // No canvas: the message goes alone.
      this.preview.hidden = true;
      this.saveButton.hidden = true;
      return;
    }
    this.image.src = card.url;
    this.image.alt = '';
    this.image.hidden = false;
    this.preview.classList.add('ready');
    this.preview.setAttribute('aria-label', `${this.o.describe()}. Share it.`);
    this.saveButton.hidden = canShareFiles(this.nav, card.file);
  }

  /** The current card's data, once drawn. */
  get data(): CardData | null {
    return this.card?.data ?? null;
  }

  async share(): Promise<ShareOutcome | null> {
    if (this.busy) return null;
    this.busy = true;
    try {
      // Drawn already, nearly always (a redraw on its way doesn't hold the share up); if not, it's worth the short wait.
      const card = this.card ?? (this.pending ? await this.pending : null);
      const outcome = await shareResult({ nav: this.nav, text: this.o.message(), file: card?.file ?? null, copy: this.o.copy ?? copyText });
      if (card && outcome !== 'shared' && outcome !== 'cancelled') this.saveButton.hidden = false;
      this.say(outcomeMessage(outcome, card != null), outcome === 'failed');
      this.o.onOutcome?.(outcome);
      return outcome;
    } finally {
      this.busy = false;
    }
  }

  async copy(): Promise<boolean> {
    const ok = await (this.o.copy ?? copyText)(this.o.message());
    this.say(ok ? 'Copied!' : 'Couldn’t copy. Here it is to copy by hand:', !ok);
    this.o.onOutcome?.(ok ? 'copied' : 'failed');
    return ok;
  }

  save(): void {
    if (!this.card) return;
    saveImage(this.card);
    this.say('Image saved');
    this.o.onOutcome?.('saved');
  }

  /** A short confirmation (or, if all else failed, the message to copy by hand). */
  private say(message: string, showText = false): void {
    window.clearTimeout(this.statusTimer);
    this.status.textContent = message;
    if (showText) {
      this.status.append(h('pre', { class: 'share-fallback' }, this.o.message()));
      return;
    }
    if (message) this.statusTimer = window.setTimeout(() => (this.status.textContent = ''), 5000);
  }
}

/** A modal sheet holding a card: "Share" from the list of past puzzles. */
export class ShareSheet {
  readonly element: HTMLDialogElement;
  private returnFocus: HTMLElement | null = null;

  constructor(
    parent: HTMLElement,
    title: string,
    readonly card: ShareCard,
    private readonly onClose: () => void,
  ) {
    const close = h('button', { class: 'ink-button primary', type: 'button', onclick: () => this.close() }, 'Close');
    this.element = h(
      'dialog',
      { class: 'share-sheet', 'aria-labelledby': 'share-sheet-title' },
      h(
        'div',
        { class: 'share-sheet-body' },
        h('h2', { class: 'share-sheet-title', id: 'share-sheet-title' }, title),
        card.element,
        h('p', { class: 'share-sheet-close' }, close),
      ),
    );
    this.element.addEventListener('cancel', (e) => {
      e.preventDefault();
      this.close();
    });
    this.element.addEventListener('click', (e) => {
      if (e.target === this.element) this.close();
    });
    parent.append(this.element);
  }

  get isOpen(): boolean {
    return this.element.open;
  }

  open(): void {
    const active = document.activeElement;
    this.returnFocus = active instanceof HTMLElement && active !== document.body ? active : null;
    this.element.showModal();
    this.card.shareButton.focus({ preventScroll: true });
  }

  close(): void {
    if (this.element.open) this.element.close();
    this.element.remove();
    if (this.returnFocus?.isConnected) this.returnFocus.focus({ preventScroll: true });
    this.onClose();
  }
}
