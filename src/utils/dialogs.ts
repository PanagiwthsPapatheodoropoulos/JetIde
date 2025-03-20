export function promptDialog(message: string, defaultValue = '', opts?: { secret?: boolean }): Promise<string | null> {
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'fixed inset-0 bg-black/60 z-[500] flex items-center justify-center font-sans';
    const form = document.createElement('form');
    form.className = 'bg-jb-panel border border-jb-border rounded-lg p-4 w-96 shadow-2xl text-jb-text';
    const label = document.createElement('div');
    label.className = 'text-[13px] mb-2 text-white';
    label.textContent = message;
    const input = document.createElement('input');
    if (opts?.secret) input.type = 'password';
    input.className = 'w-full px-3 py-1.5 bg-jb-bg border border-jb-border focus:border-jb-blue rounded text-white text-[13px] outline-none mb-3';
    input.value = defaultValue;
    const row = document.createElement('div');
    row.className = 'flex justify-end gap-2 text-[12px]';
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.textContent = 'Cancel';
    cancel.className = 'px-3 py-1 text-jb-textDim hover:bg-jb-hover rounded';
    const ok = document.createElement('button');
    ok.type = 'submit';
    ok.textContent = 'OK';
    ok.className = 'px-3 py-1 bg-jb-blue hover:bg-blue-600 text-white rounded font-medium';
    row.append(cancel, ok);
    form.append(label, input, row);
    overlay.append(form);

    const done = (v: string | null) => { overlay.remove(); resolve(v); };
    form.onsubmit = (e) => { e.preventDefault(); done(input.value); };
    cancel.onclick = () => done(null);
    overlay.onkeydown = (e) => { if (e.key === 'Escape') done(null); };
    overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) done(null); });
    document.body.append(overlay);
    input.focus();
    input.select();
  });
}
