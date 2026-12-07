/**
 * "What's new": the notice from src/data/whatsNew.json, printed like a
 * clipping from a gazette. A modal <dialog> that never stands in the way:
 * "Got it", the × button, Escape or a tap outside all close it, and each
 * item's button closes it and goes straight to that feature.
 *
 * Which items show, and when it opens by itself, is decided in
 * game/whatsNew.ts; this only draws it.
 */
import type { Notice, NoticeAction, NoticeContext } from '../game/whatsNew';
import { visibleItems } from '../game/whatsNew';
import { h, roman } from './dom';

const FLEURON =
  '<svg viewBox="0 0 120 16" aria-hidden="true"><path d="M4 8h40M76 8h40" stroke="currentColor" stroke-width="0.8"/><path d="M60 2.5c3 2.6 3 8.4 0 11-3-2.6-3-8.4 0-11z" fill="currentColor"/><path d="M60 8c-4-4.2-9.5-4.6-12-1.4 2.6 1.8 7.6 2.4 12 1.4zM60 8c4-4.2 9.5-4.6 12-1.4-2.6 1.8-7.6 2.4-12 1.4z" fill="currentColor"/><circle cx="47" cy="8" r="1.2" fill="currentColor"/><circle cx="73" cy="8" r="1.2" fill="currentColor"/></svg>';

export interface WhatsNewOptions {
  notice: Notice;
  /** What the items are shown against; read afresh on every open and refresh. */
  context: () => NoticeContext;
  /** Closed by any means (an action included): the version shouldn't open by itself again. */
  onClose: (version: string) => void;
  /** An item's button: the notice is already closed. */
  onAction: (target: NoticeAction) => void;
}

export class WhatsNew {
  readonly element: HTMLDialogElement;
  private readonly list: HTMLOListElement;
  private returnFocus: HTMLElement | null = null;
  private pressedBackdrop = false;

  constructor(
    parent: HTMLElement,
    private readonly o: WhatsNewOptions,
  ) {
    const n = o.notice;
    this.element = h('dialog', { class: 'whats-new', 'aria-labelledby': 'wn-title', 'aria-describedby': 'wn-intro' });
    this.element.addEventListener('cancel', (e) => {
      e.preventDefault();
      this.close();
    });
    // Both ends of the tap must be on the backdrop, so a text selection dragged out doesn't close it.
    this.element.addEventListener('pointerdown', (e) => (this.pressedBackdrop = e.target === this.element));
    this.element.addEventListener('click', (e) => {
      if (e.target === this.element && this.pressedBackdrop) this.close();
      this.pressedBackdrop = false;
    });
    this.list = h('ol', { class: 'wn-items' });
    const gotIt = h('button', { class: 'ink-button primary wn-got-it', type: 'button', onclick: () => this.close() }, 'Got it');
    this.element.append(
      h(
        'div',
        { class: 'wn-sheet' },
        h(
          'div',
          { class: 'wn-scroll' },
          h('button', { class: 'wn-x', type: 'button', 'aria-label': 'Close', title: 'Close', onclick: () => this.close() }, '×'),
          h('p', { class: 'wn-running' }, h('span', null, 'What’s new'), h('span', null, 'Chronomap')),
          h('h2', { class: 'wn-title', id: 'wn-title', tabindex: '-1' }, n.heading),
          h('div', { class: 'wn-ornament', 'aria-hidden': 'true', html: FLEURON }),
          h('p', { class: 'wn-intro', id: 'wn-intro' }, n.intro),
          this.list,
        ),
        h('footer', { class: 'wn-actions' }, gotIt),
      ),
    );
    parent.append(this.element);
  }

  get notice(): Notice {
    return this.o.notice;
  }

  get isOpen(): boolean {
    return this.element.open;
  }

  open(): void {
    if (this.element.open) return;
    const active = document.activeElement;
    this.returnFocus = active instanceof HTMLElement && active !== document.body ? active : null;
    this.refresh();
    this.element.showModal();
    this.element.querySelector<HTMLElement>('.wn-scroll')!.scrollTop = 0;
    this.element.querySelector<HTMLElement>('#wn-title')!.focus({ preventScroll: true });
  }

  /** Redraws the items, as the context may have changed (the player's name became known). */
  refresh(): void {
    const items = visibleItems(this.o.notice, this.o.context());
    this.list.replaceChildren(
      ...items.map((item, i) =>
        h(
          'li',
          { class: 'wn-item', dataset: { item: item.id } },
          h('h3', { class: 'wn-item-title' }, h('span', { class: 'wn-numeral', 'aria-hidden': 'true' }, `${roman(i + 1)}.`), ' ', item.title),
          h('p', { class: 'wn-item-text' }, item.description),
          h('p', { class: 'wn-howto' }, h('span', { class: 'wn-howto-label' }, 'How to: '), item.howTo),
          item.action
            ? h(
                'p',
                { class: 'wn-item-action' },
                h('button', { class: 'ink-button subtle', type: 'button', onclick: () => this.act(item.action!.target) }, item.action.label),
              )
            : null,
        ),
      ),
    );
  }

  /** Closes it; focus goes back where it was unless the caller is moving on. */
  close(restoreFocus = true): void {
    if (!this.element.open) return;
    this.element.close();
    this.o.onClose(this.o.notice.version);
    if (restoreFocus && this.returnFocus?.isConnected) this.returnFocus.focus({ preventScroll: true });
    this.returnFocus = null;
  }

  private act(target: NoticeAction): void {
    this.close(false);
    this.o.onAction(target);
  }
}
