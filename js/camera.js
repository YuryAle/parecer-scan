// Câmera própria do app: abre sempre na câmera TRASEIRA e, no lote,
// tira várias fotos seguidas sem sair da tela.

let stream = null;

async function abrirStream() {
  const base = { width: { ideal: 3840 }, height: { ideal: 2160 } };
  const tentativas = [
    { video: { ...base, facingMode: { exact: 'environment' } }, audio: false },
    { video: { ...base, facingMode: 'environment' }, audio: false },
  ];
  let erro;
  for (const c of tentativas) {
    try { return await navigator.mediaDevices.getUserMedia(c); } catch (e) { erro = e; }
  }
  throw erro;
}

export function cameraDisponivel() {
  return !!navigator.mediaDevices?.getUserMedia;
}

// Abre a câmera em tela cheia.
// modo 'uma': devolve a 1ª foto e fecha. modo 'lote': chama aoFoto(blob) a cada clique até "Concluir".
export function abrirCamera({ modo = 'uma', aoFoto, aoFechar, contagemInicial = 0 }) {
  return new Promise(async (resolver, rejeitar) => {
    const el = document.createElement('div');
    el.className = 'camera';
    el.innerHTML = `
      <video playsinline muted autoplay></video>
      <div class="cam-guia"></div>
      <div class="cam-clarao"></div>
      <div class="cam-topo">
        <button class="cam-btn" data-a="fechar" aria-label="Fechar">✕</button>
        <span class="cam-dica">${modo === 'lote' ? 'Enquadre o parecer e toque no botão. Pode tirar várias.' : 'Enquadre o parecer inteiro'}</span>
        <button class="cam-btn" data-a="flash" aria-label="Flash" hidden>⚡</button>
      </div>
      <div class="cam-base">
        <div class="cam-ultima"></div>
        <button class="cam-disparo" data-a="foto" aria-label="Tirar foto"></button>
        ${modo === 'lote' ? '<button class="cam-ok" data-a="ok">Concluir <span class="cam-n">0</span></button>' : '<span style="width:84px"></span>'}
      </div>`;
    document.body.appendChild(el);
    const video = el.querySelector('video');
    let n = contagemInicial, torch = false, fechado = false;
    el.querySelector('.cam-n') && (el.querySelector('.cam-n').textContent = n);

    const fechar = () => {
      if (fechado) return;
      fechado = true;
      stream?.getTracks().forEach(t => t.stop());
      stream = null;
      el.remove();
      aoFechar?.();
    };

    try {
      stream = await abrirStream();
      video.srcObject = stream;
      await video.play().catch(() => {});
    } catch (e) {
      fechar();
      rejeitar(e);
      return;
    }
    const track = stream.getVideoTracks()[0];
    try {
      const cap = track.getCapabilities?.() || {};
      if (cap.torch) el.querySelector('[data-a=flash]').hidden = false;
      if (cap.focusMode?.includes('continuous')) track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {});
    } catch {}

    // Copia o quadro na hora (o botão fica livre) e grava o JPEG depois.
    const capturar = async () => {
      const vw = video.videoWidth, vh = video.videoHeight;
      if ((vw < 1600 && vh < 1600) && 'ImageCapture' in window) {
        try { return { blob: new ImageCapture(track).takePhoto() }; } catch {}
      }
      const c = document.createElement('canvas');
      c.width = vw; c.height = vh;
      c.getContext('2d').drawImage(video, 0, 0, vw, vh);
      return { blob: new Promise(ok => c.toBlob(ok, 'image/jpeg', 0.92)), quadro: c };
    };

    let ocupado = false;
    el.addEventListener('click', async ev => {
      const a = ev.target.closest('[data-a]')?.dataset.a;
      if (!a) return;
      if (a === 'fechar') { fechar(); resolver(null); }
      if (a === 'ok') { fechar(); resolver(n); }
      if (a === 'flash') {
        torch = !torch;
        track.applyConstraints({ advanced: [{ torch }] }).catch(() => {});
        ev.target.classList.toggle('ligado', torch);
      }
      if (a === 'foto' && !ocupado) {
        ocupado = true;
        const clarao = el.querySelector('.cam-clarao');
        clarao.classList.remove('pisca'); void clarao.offsetWidth; clarao.classList.add('pisca');
        try {
          const { blob, quadro } = await capturar();
          if (modo === 'uma') { const b = await blob; fechar(); resolver(b); return; }
          n++;
          el.querySelector('.cam-n').textContent = n;
          const ult = el.querySelector('.cam-ultima');
          if (quadro) {
            const m = document.createElement('canvas'); m.width = 120; m.height = Math.round(120 * quadro.height / quadro.width);
            m.getContext('2d').drawImage(quadro, 0, 0, m.width, m.height);
            ult.style.backgroundImage = `url(${m.toDataURL('image/jpeg', 0.6)})`;
          }
          ocupado = false;
          const b = await blob;
          if (!quadro) ult.style.backgroundImage = `url(${URL.createObjectURL(b)})`;
          aoFoto?.(b);
        } finally { ocupado = false; }
      }
    });
  });
}
