/* ═══════════════════════════════════════════════════════════
   sidepanel/photo-utils.js — leitura e redução de imagens (DOM)
   Toda foto é reduzida antes de salvar: JPEG com lado maior de
   até `maxSide` px. Uma foto de celular de 4 MB vira ~100 KB.
   ═══════════════════════════════════════════════════════════ */

export const ACCEPTED_PHOTO_TYPES = /^image\/(png|jpe?g|webp)$/i;

export async function resizePhoto(file, { maxSide = 1280, quality = 0.82 } = {}) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvas.toDataURL('image/jpeg', quality);
}

/** Fotos de imóveis da base: um pouco menores que a do avaliando (aparecem em cards). */
export function resizePropertyPhoto(file) {
  return resizePhoto(file, { maxSide: 1024, quality: 0.78 });
}

/**
 * Galeria editável (formulário e diálogo de venda).
 * @param {HTMLElement} root  contêiner com .photo-gallery__list, input[type=file] e .photo-gallery__hint
 * @param {{ getMax: () => number, onLimit: (max: number) => void, onError: (msg: string) => void, onChange?: () => void }} opts
 */
export function createPhotoGallery(root, opts) {
  let photos = [];
  const list = root.querySelector('.photo-gallery__list');
  const input = root.querySelector('input[type="file"]');
  const hint = root.querySelector('.photo-gallery__hint');
  const addBtn = root.querySelector('.photo-gallery__add');

  function render() {
    const max = opts.getMax();
    list.replaceChildren();
    photos.forEach((src, index) => {
      const fig = document.createElement('figure');
      fig.className = `photo-gallery__item${index === 0 ? ' is-cover' : ''}${index >= max ? ' is-locked' : ''}`;
      const img = document.createElement('img');
      img.src = src;
      img.alt = index === 0 ? 'Foto de capa' : `Foto ${index + 1}`;
      fig.appendChild(img);
      if (index === 0) {
        const tag = document.createElement('span');
        tag.className = 'photo-gallery__tag';
        tag.textContent = 'Capa';
        fig.appendChild(tag);
      }
      const actions = document.createElement('div');
      actions.className = 'photo-gallery__actions';
      if (index > 0) actions.appendChild(button('★', 'Usar como capa', () => { photos.unshift(...photos.splice(index, 1)); changed(); }));
      actions.appendChild(button('✕', 'Remover foto', () => { photos.splice(index, 1); changed(); }));
      fig.appendChild(actions);
      list.appendChild(fig);
    });
    const remaining = Math.max(0, max - photos.length);
    if (addBtn) addBtn.classList.toggle('is-disabled', remaining === 0);
    if (hint) {
      hint.textContent = photos.length
        ? `${photos.length}/${max} foto${max === 1 ? '' : 's'} · a primeira é a capa dos cards e do laudo`
        : `Até ${max} foto${max === 1 ? '' : 's'} (JPG, PNG ou WEBP). Ficam só neste navegador.`;
    }
  }

  function button(label, title, onClick) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = label;
    btn.title = title;
    btn.setAttribute('aria-label', title);
    btn.addEventListener('click', onClick);
    return btn;
  }

  function changed() {
    render();
    opts.onChange?.();
  }

  input.addEventListener('change', async () => {
    const files = [...(input.files || [])];
    input.value = '';
    const max = opts.getMax();
    const free = max - photos.length;
    if (free <= 0) return opts.onLimit(max);
    const accepted = files.filter((f) => ACCEPTED_PHOTO_TYPES.test(f.type));
    if (accepted.length < files.length) opts.onError('Algumas imagens foram ignoradas: use JPG, PNG ou WEBP.');
    if (accepted.length > free) opts.onLimit(max);
    for (const file of accepted.slice(0, free)) {
      try {
        photos.push(await resizePropertyPhoto(file));
      } catch (error) {
        console.error(error);
        opts.onError('Não foi possível ler uma das imagens.');
      }
    }
    changed();
  });

  addBtn?.addEventListener('click', (e) => {
    if (photos.length >= opts.getMax()) {
      e.preventDefault();
      opts.onLimit(opts.getMax());
    }
  });

  return {
    set(list) { photos = [...(list || [])]; render(); },
    get() { return [...photos]; },
    render,
  };
}
