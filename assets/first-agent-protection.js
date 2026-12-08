/* Browser-level deterrents for this web book; not a DRM or server access boundary. */
(() => {
  'use strict';
  const book = document.querySelector('.agent-book');
  if (!book) return;
  const notice = document.querySelector('[data-reader-notice]');
  let noticeTimer;
  const explain = () => {
    if (!notice) return;
    clearTimeout(noticeTimer);
    notice.hidden = false;
    notice.textContent = '이 책은 웹 열람용입니다. 본문 복사·인쇄·파일 저장을 제한합니다.';
    noticeTimer = setTimeout(() => { notice.hidden = true; }, 4000);
  };
  const editable = target => target instanceof Element && Boolean(
    target.closest('input, textarea, select, [contenteditable="true"], [role="textbox"]')
  );
  const inBook = target => target instanceof Node && book.contains(target);
  const selectionTouchesBook = () => {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed) return false;
    for (let index = 0; index < selection.rangeCount; index += 1) {
      if (selection.getRangeAt(index).intersectsNode(book)) return true;
    }
    return false;
  };
  const block = event => { event.preventDefault(); explain(); };
  for (const name of ['copy', 'cut']) {
    document.addEventListener(name, event => {
      if (!editable(event.target) && (inBook(event.target) || selectionTouchesBook())) block(event);
    }, true);
  }
  book.addEventListener('selectstart', event => {
    if (!editable(event.target)) event.preventDefault();
  });
  book.addEventListener('dragstart', event => {
    if (!editable(event.target)) block(event);
  });
  book.addEventListener('contextmenu', event => {
    // Keep normal link sharing and keyboard navigation available.
    if (!editable(event.target) && !(event.target instanceof Element && event.target.closest('a'))) block(event);
  });
  book.querySelectorAll('img').forEach(image => { image.draggable = false; });
  document.addEventListener('keydown', event => {
    if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
    const key = event.key.toLowerCase();
    if (key === 'p' || key === 's') { block(event); return; }
    if (editable(event.target)) return;
    if (!event.shiftKey && ['a', 'c', 'x'].includes(key) && (
      inBook(event.target) || selectionTouchesBook() ||
      (book.hasAttribute('data-reading-chapter') && event.target === document.body)
    )) block(event);
  }, true);
})();
