// Move the original controls so labels, availability and handlers stay in sync with the chat.
export function bindHeaderActions(header) {
  const more = header.querySelector('#headerMore');
  const menu = more.popoverTargetElement;
  const slots = [...header.querySelectorAll('[data-overflow]')].map(button => {
    const slot = document.createComment(button.id);
    button.before(slot);
    return {button, slot};
  });
  let compact = false;
  function sync() {
    if (!header.clientWidth) return;
    const narrow = more.checkVisibility();
    if (compact === narrow) return;
    compact = narrow;
    const focused = document.activeElement;
    const activeButton = slots.find(({button}) => button === focused);
    if (menu.matches(':popover-open')) menu.hidePopover();
    for (const {button,slot} of slots) {
      if (compact) menu.append(button);
      else slot.after(button);
    }
    if (compact && activeButton) more.focus();
    if (!compact && (activeButton || focused === more)) {
      (activeButton || slots.find(({button}) => !button.hidden))?.button.focus();
    }
  }
  new ResizeObserver(sync).observe(header);
  menu.addEventListener('beforetoggle', event => {
    if (event.newState === 'open') sync();
  });
  sync();
  menu.addEventListener('toggle', () => {
    if (menu.matches(':popover-open')) menu.querySelector('button:not([hidden]):enabled')?.focus();
  });
  menu.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (!button) return;
    const panel = button.popoverTargetElement;
    if (panel) event.preventDefault();
    menu.hidePopover();
    more.focus();
    if (panel) {
      panel.showPopover({source:more});
      panel.querySelector('select,button:enabled,summary')?.focus();
    }
  }, true);
}

export function focusHeaderAction(button) {
  (button.checkVisibility() ? button : document.getElementById('headerMore')).focus();
}
