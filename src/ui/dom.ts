export function createDOM(document: Document) {
  function el<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    className = '',
    text?: string,
  ): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function button(label: string, action: () => void, shortcut?: string, className = '') {
    const node = el('button', 'button ' + className);
    node.type = 'button';
    node.append(el('span', 'button-label', label));
    if (shortcut) node.append(el('kbd', '', shortcut));
    node.addEventListener('click', action);
    return node;
  }
  return { el, button };
}

export function setText(node: HTMLElement, value: string): void {
  if (node.textContent !== value) node.textContent = value;
}

export function setButtonLabel(node: HTMLButtonElement, value: string): void {
  const label = node.querySelector<HTMLElement>('.button-label');
  if (label) setText(label, value);
}

export function scientific(value: number): string {
  if (!Number.isFinite(value)) return '—';
  if (value === 0) return '0';
  if (Math.abs(value) >= 0.01 && Math.abs(value) < 1000) {
    return Number(value.toPrecision(3)).toString();
  }
  return value.toExponential(1).replace('e+', 'e');
}

export function count(value: number): string {
  return Math.max(0, Math.floor(value)).toLocaleString('en-GB');
}

export function setInputValue(input: HTMLInputElement, value: number | string): void {
  const next = String(value);
  if (input.value !== next) input.value = next;
}
