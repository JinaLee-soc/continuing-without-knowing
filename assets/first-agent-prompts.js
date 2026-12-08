/* Only explicitly labelled exercise requests have a copy action. */
(() => {
  'use strict';
  function attach() {
    document.querySelectorAll('[data-agent-content] p, .prose p').forEach(label => {
      if (label.textContent.trim() !== '요청문 복사' || label.children.length !== 1 || label.firstElementChild.tagName !== 'STRONG') return;
      const request = label.nextElementSibling;
      if (!request || !['BLOCKQUOTE', 'PRE'].includes(request.tagName)) return;
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'agent-prompt-copy';
      button.textContent = '요청문 복사';
      const status = document.createElement('span');
      status.className = 'agent-prompt-status';
      status.setAttribute('role', 'status');
      label.classList.add('agent-prompt-actions');
      label.replaceChildren(button, status);
      button.addEventListener('click', async () => {
        button.disabled = true;
        status.textContent = '';
        try {
          await navigator.clipboard.writeText(request.innerText.trim());
          status.textContent = '복사했습니다.';
        } catch {
          status.textContent = '복사하지 못했습니다. 브라우저의 클립보드 권한을 확인해 주세요.';
        } finally {
          button.disabled = false;
        }
      });
    });
  }
  document.addEventListener('agent-content-ready', attach);
  attach();
})();
