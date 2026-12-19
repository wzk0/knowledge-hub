import { buttonClasses } from '@usememos/ui';

const SVG_NS = 'http://www.w3.org/2000/svg';
const PAD = 16;

// Preserve cell widths, wrapping and inline Markdown without serializing the
// surrounding page, its scroll container or any of the controls.
const tableStyles = [
  'display', 'box-sizing', 'border-collapse', 'border-spacing', 'border', 'border-bottom',
  'background-color', 'color', 'font', 'line-height', 'letter-spacing', 'white-space',
  'text-align', 'vertical-align', 'text-decoration', 'padding', 'margin', 'border-radius',
  'overflow-wrap', 'word-break', 'width', 'height', 'position', 'top', 'left', 'transform',
];

async function tableImage(table: HTMLTableElement): Promise<SVGSVGElement> {
  const copy = table.cloneNode(true) as HTMLTableElement;
  const originals = [table, ...table.querySelectorAll('*')];
  const copies = [copy, ...copy.querySelectorAll('*')];
  originals.forEach((el, i) => {
    const clone = copies[i];
    if (!(clone instanceof HTMLElement)) return;
    const style = getComputedStyle(el);
    for (const key of tableStyles) clone.style.setProperty(key, style.getPropertyValue(key));
  });

  // An SVG loaded as an image cannot fetch its own subresources. Embed local
  // attachments only, and use the author's alt text for remote images.
  await Promise.all([...copy.querySelectorAll('img')].map(async img => {
    try {
      const url = new URL(img.src, document.baseURI);
      if (url.origin !== location.origin) throw new Error();
      const res = await fetch(url);
      if (!res.ok || !res.headers.get('Content-Type')?.startsWith('image/')) throw new Error();
      const blob = await res.blob();
      img.src = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = reject;
        reader.readAsDataURL(blob);
      });
    } catch {
      img.replaceWith(img.alt || '[图片]');
    }
  }));
  const svg = document.createElementNS(SVG_NS, 'svg');
  const box = document.createElementNS(SVG_NS, 'foreignObject');
  box.setAttribute('width', '100%');
  box.setAttribute('height', '100%');
  box.append(copy);
  svg.append(box);
  return svg;
}

async function exportPng(source: HTMLTableElement | SVGSVGElement, filename: string) {
  await document.fonts.ready;
  const table = source instanceof HTMLTableElement;
  const svg = table ? await tableImage(source) : source.cloneNode(true) as SVGSVGElement;
  const view = svg.viewBox.baseVal;
  const width = Math.ceil(table ? Math.max(source.scrollWidth, source.offsetWidth) : view.width || source.clientWidth);
  const height = Math.ceil(table ? Math.max(source.scrollHeight, source.offsetHeight) : view.height || source.clientHeight);
  if (!width || !height) throw new Error('内容尚未加载');
  svg.style.removeProperty('height');
  svg.style.fontFamily = getComputedStyle(source).fontFamily;
  svg.setAttribute('width', String(width));
  svg.setAttribute('height', String(height));
  if (!view.width) svg.setAttribute('viewBox', `0 0 ${width} ${height}`);

  // A data URL keeps the SVG self-contained under the site's img-src policy.
  const img = new Image();
  img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(svg));
  await img.decode();

  const w = width + 2 * PAD;
  const h = height + 2 * PAD;
  // Limit memory on mobile, reducing resolution rather than cropping content.
  const scale = Math.min(2, 8192 / Math.max(w, h), Math.sqrt(12_000_000 / (w * h)));
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(w * scale);
  canvas.height = Math.ceil(h * scale);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('画布不可用');
  ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--mu-surface').trim();
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.scale(scale, scale);
  ctx.drawImage(img, PAD, PAD, width, height);
  const png = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('PNG 编码失败')), 'image/png'),
  );
  const link = document.createElement('a');
  link.href = URL.createObjectURL(png);
  link.download = filename.replace(/[\\/:*?"<>|]/g, '-') + '.png';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}

export function exportButton(source: HTMLTableElement | SVGSVGElement, kind: string, index: number) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = `export-png ${buttonClasses({ variant: 'neutral', size: 'sm' })}`;
  button.title = `将完整${kind}导出为 PNG 图片`;
  button.setAttribute('aria-label', `导出${kind}图片`);
  button.innerHTML = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12m-5-5 5 5 5-5M4 16v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3"/></svg>';
  const label = document.createElement('span');
  label.setAttribute('aria-live', 'polite');
  label.textContent = 'PNG';
  button.append(label);
  button.addEventListener('click', async () => {
    button.disabled = true;
    button.dataset.state = 'busy';
    label.textContent = '…';
    try {
      const title = source.closest('.doc-card')?.querySelector('.doc-title')?.textContent || '文档';
      await exportPng(source, `${title.slice(0, 48)}-${kind}-${index}`);
      button.dataset.state = 'done';
      label.textContent = '完成';
    } catch {
      button.dataset.state = 'error';
      label.textContent = '失败';
    } finally {
      setTimeout(() => {
        label.textContent = 'PNG';
        delete button.dataset.state;
        button.disabled = false;
      }, 1600);
    }
  });
  return button;
}
