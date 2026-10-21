/**
 * JetBrains-style modal dialogs (Confirm, Alert, Prompt) replacing ugly native browser popups.
 */

export interface ConfirmOptions {
  title?: string;
  message: string;
  okText?: string;
  cancelText?: string;
  danger?: boolean;
  icon?: 'trash' | 'danger' | 'warning' | 'question' | 'info';
}

export interface AlertOptions {
  title?: string;
  message: string;
  okText?: string;
  icon?: 'info' | 'warning' | 'danger';
}

export interface PromptOptions {
  title?: string;
  secret?: boolean;
  okText?: string;
  cancelText?: string;
  placeholder?: string;
}

const ICONS = {
  trash: `<svg class="w-4 h-4 text-[#e05555] shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>`,
  danger: `<svg class="w-4 h-4 text-[#e05555] shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>`,
  warning: `<svg class="w-4 h-4 text-amber-400 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>`,
  question: `<svg class="w-4 h-4 text-jb-blue shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>`,
  info: `<svg class="w-4 h-4 text-jb-blue shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>`,
  close: `<svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>`,
};

/**
 * Sleek JetBrains-style Confirmation Modal (replaces window.confirm).
 */
export function confirmDialog(opts: ConfirmOptions | string): Promise<boolean> {
  const options: ConfirmOptions = typeof opts === 'string' ? { message: opts } : opts;
  const isDelete = options.danger || /trash|delete|remove|discard/i.test(options.message);
  const title = options.title ?? (isDelete ? 'Confirm Deletion' : 'Confirm Action');
  const okText = options.okText ?? (isDelete ? 'Delete' : 'OK');
  const cancelText = options.cancelText ?? 'Cancel';
  const iconKey = options.icon ?? (isDelete ? 'trash' : 'question');

  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'fixed inset-0 bg-black/60 z-[600] flex items-center justify-center font-sans p-4 animate-fade-in backdrop-blur-[2px] select-none';

    const card = document.createElement('div');
    card.className = 'bg-[#2b2d30] border border-[#393b40] rounded-lg shadow-2xl text-jb-text w-[440px] max-w-[95vw] overflow-hidden flex flex-col animate-scale-in';

    // Header
    const header = document.createElement('div');
    header.className = 'flex items-center justify-between px-4 py-2.5 bg-[#26282b] border-b border-[#393b40]';
    header.innerHTML = `
      <div class="flex items-center gap-2 min-w-0">
        ${ICONS[iconKey] || ICONS.question}
        <span class="font-semibold text-white text-[13px] truncate">${escapeHtml(title)}</span>
      </div>
      <button type="button" class="close-btn p-1 rounded text-[#7d818a] hover:text-white hover:bg-[#393b40] transition-colors" title="Close (Esc)">
        ${ICONS.close}
      </button>
    `;

    // Message Body
    const body = document.createElement('div');
    body.className = 'px-5 py-4 text-[12.5px] text-[#bcbec4] leading-relaxed break-words whitespace-pre-wrap select-text';
    body.textContent = options.message;

    // Footer
    const footer = document.createElement('div');
    footer.className = 'flex items-center justify-end gap-2 px-4 py-2.5 bg-[#26282b] border-t border-[#393b40] text-[12px]';

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.textContent = cancelText;
    cancelBtn.className = 'px-3 py-1 rounded text-[#bcbec4] hover:bg-[#393b40] hover:text-white transition-colors outline-none focus:ring-1 focus:ring-jb-blue';

    const okBtn = document.createElement('button');
    okBtn.type = 'button';
    okBtn.textContent = okText;
    okBtn.className = options.danger || isDelete
      ? 'px-3.5 py-1 rounded font-medium text-white bg-[#c74c4c] hover:bg-[#b03e3e] transition-colors outline-none focus:ring-1 focus:ring-red-400'
      : 'px-3.5 py-1 rounded font-medium text-white bg-jb-blue hover:bg-blue-600 transition-colors outline-none focus:ring-1 focus:ring-blue-400';

    footer.append(cancelBtn, okBtn);
    card.append(header, body, footer);
    overlay.append(card);

    let finished = false;
    const finish = (result: boolean) => {
      if (finished) return;
      finished = true;
      document.removeEventListener('keydown', handleKey);
      overlay.remove();
      resolve(result);
    };

    header.querySelector('.close-btn')?.addEventListener('click', () => finish(false));
    cancelBtn.addEventListener('click', () => finish(false));
    okBtn.addEventListener('click', () => finish(true));
    overlay.addEventListener('mousedown', (e) => {
      if (e.target === overlay) finish(false);
    });

    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        finish(false);
      } else if (e.key === 'Enter') {
        const active = document.activeElement as HTMLElement | null;
        if (active === cancelBtn || active?.closest?.('.close-btn')) return;   // let the focused Cancel / ✕ handle its own click
        e.preventDefault();
        e.stopPropagation();
        finish(true);
      }
    };
    document.addEventListener('keydown', handleKey);

    document.body.append(overlay);
    okBtn.focus();
  });
}

/**
 * Sleek JetBrains-style Alert Modal (replaces window.alert).
 */
export function alertDialog(opts: AlertOptions | string): Promise<void> {
  const options: AlertOptions = typeof opts === 'string' ? { message: opts } : opts;
  const title = options.title ?? 'Notice';
  const okText = options.okText ?? 'OK';
  const iconKey = options.icon ?? 'info';

  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'fixed inset-0 bg-black/60 z-[600] flex items-center justify-center font-sans p-4 animate-fade-in backdrop-blur-[2px] select-none';

    const card = document.createElement('div');
    card.className = 'bg-[#2b2d30] border border-[#393b40] rounded-lg shadow-2xl text-jb-text w-[400px] max-w-[95vw] overflow-hidden flex flex-col animate-scale-in';

    const header = document.createElement('div');
    header.className = 'flex items-center justify-between px-4 py-2.5 bg-[#26282b] border-b border-[#393b40]';
    header.innerHTML = `
      <div class="flex items-center gap-2 min-w-0">
        ${ICONS[iconKey] || ICONS.info}
        <span class="font-semibold text-white text-[13px] truncate">${escapeHtml(title)}</span>
      </div>
      <button type="button" class="close-btn p-1 rounded text-[#7d818a] hover:text-white hover:bg-[#393b40] transition-colors" title="Close (Esc)">
        ${ICONS.close}
      </button>
    `;

    const body = document.createElement('div');
    body.className = 'px-5 py-4 text-[12.5px] text-[#bcbec4] leading-relaxed break-words whitespace-pre-wrap select-text';
    body.textContent = options.message;

    const footer = document.createElement('div');
    footer.className = 'flex items-center justify-end px-4 py-2.5 bg-[#26282b] border-t border-[#393b40] text-[12px]';

    const okBtn = document.createElement('button');
    okBtn.type = 'button';
    okBtn.textContent = okText;
    okBtn.className = 'px-4 py-1 rounded font-medium text-white bg-jb-blue hover:bg-blue-600 transition-colors outline-none focus:ring-1 focus:ring-blue-400';

    footer.append(okBtn);
    card.append(header, body, footer);
    overlay.append(card);

    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      document.removeEventListener('keydown', handleKey);
      overlay.remove();
      resolve();
    };

    header.querySelector('.close-btn')?.addEventListener('click', finish);
    okBtn.addEventListener('click', finish);
    overlay.addEventListener('mousedown', (e) => {
      if (e.target === overlay) finish();
    });

    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' || e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        finish();
      }
    };
    document.addEventListener('keydown', handleKey);

    document.body.append(overlay);
    okBtn.focus();
  });
}

/**
 * Sleek JetBrains-style Prompt Modal (replaces window.prompt).
 */
export function promptDialog(message: string, defaultValue = '', opts?: PromptOptions): Promise<string | null> {
  const title = opts?.title ?? 'Input';
  const okText = opts?.okText ?? 'OK';
  const cancelText = opts?.cancelText ?? 'Cancel';

  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'fixed inset-0 bg-black/60 z-[600] flex items-center justify-center font-sans p-4 animate-fade-in backdrop-blur-[2px] select-none';

    const form = document.createElement('form');
    form.className = 'bg-[#2b2d30] border border-[#393b40] rounded-lg shadow-2xl text-jb-text w-[440px] max-w-[95vw] overflow-hidden flex flex-col animate-scale-in';

    const header = document.createElement('div');
    header.className = 'flex items-center justify-between px-4 py-2.5 bg-[#26282b] border-b border-[#393b40]';
    header.innerHTML = `
      <div class="flex items-center gap-2 min-w-0">
        ${ICONS.question}
        <span class="font-semibold text-white text-[13px] truncate">${escapeHtml(title)}</span>
      </div>
      <button type="button" class="close-btn p-1 rounded text-[#7d818a] hover:text-white hover:bg-[#393b40] transition-colors" title="Close (Esc)">
        ${ICONS.close}
      </button>
    `;

    const body = document.createElement('div');
    body.className = 'p-4 space-y-2';

    const label = document.createElement('div');
    label.className = 'text-[12.5px] text-[#bcbec4] select-text';
    label.textContent = message;

    const input = document.createElement('input');
    if (opts?.secret) input.type = 'password';
    if (opts?.placeholder) input.placeholder = opts.placeholder;
    input.className = 'w-full px-3 py-1.5 bg-jb-bg border border-jb-border focus:border-jb-blue rounded text-white text-[12.5px] outline-none font-mono';
    input.value = defaultValue;

    body.append(label, input);

    const footer = document.createElement('div');
    footer.className = 'flex justify-end gap-2 px-4 py-2.5 bg-[#26282b] border-t border-[#393b40] text-[12px]';

    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.textContent = cancelText;
    cancel.className = 'px-3 py-1 rounded text-[#bcbec4] hover:bg-[#393b40] hover:text-white transition-colors outline-none focus:ring-1 focus:ring-jb-blue';

    const ok = document.createElement('button');
    ok.type = 'submit';
    ok.textContent = okText;
    ok.className = 'px-4 py-1 bg-jb-blue hover:bg-blue-600 text-white rounded font-medium transition-colors outline-none focus:ring-1 focus:ring-blue-400';

    footer.append(cancel, ok);
    form.append(header, body, footer);
    overlay.append(form);

    let finished = false;
    const finish = (v: string | null) => {
      if (finished) return;
      finished = true;
      document.removeEventListener('keydown', handleKey);
      overlay.remove();
      resolve(v);
    };

    header.querySelector('.close-btn')?.addEventListener('click', () => finish(null));
    form.onsubmit = (e) => { e.preventDefault(); finish(input.value); };
    cancel.onclick = () => finish(null);
    overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) finish(null); });

    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        finish(null);
      }
    };
    document.addEventListener('keydown', handleKey);

    document.body.append(overlay);
    input.focus();
    input.select();
  });
}

function escapeHtml(str: string): string {
  return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
