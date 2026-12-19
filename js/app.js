import * as db from './db.js';
import * as scan from './scan.js';
import { lerComGemini, lerNoCelular, escolherModelo } from './ai.js';
import { jpegParaPdf } from './pdf.js';
import { ehApp, salvarNoCelular, apagarDoCelular, compartilharNoApp, copiarTexto, abrirLink, buscarAtualizacao } from './nativo.js';
import { VERSAO, LINK_APK } from './versao.js';
import { abrirCamera, cameraDisponivel } from './camera.js';
import { ESPECIALIDADES_PADRAO, BLOCOS_PADRAO, HOSPITAIS_PADRAO, VERSAO_LISTAS, MEDICOS_PADRAO, melhorBloco, melhorOpcao, normalizar, textoParaLista, regraCardiologia } from './lists.js';

// ================= Configurações =================
const PADRAO = {
  modeloPlanilha: 'acionamento', // acionamento | camed
  colaborador: '',
  ciente: 'CIENTE',
  hospital: '',
  tipo: 'PARECER',
  chave: '',
  modelo: '',
  modoLeitura: 'gemini',  // gemini | celular | manual
  camera: 'sistema',      // sistema (câmera do celular) | app (câmera do app)
  soTopo: true,
  formatoEnvio: 'pdf',    // pdf | imagem
  limpezaDias: 0,
  especialidades: ESPECIALIDADES_PADRAO,
  blocos: BLOCOS_PADRAO,
  hospitais: HOSPITAIS_PADRAO,
};
let cfg = { ...PADRAO, ...JSON.parse(localStorage.getItem('cfg') || '{}') };
const salvarCfg = () => localStorage.setItem('cfg', JSON.stringify(cfg));
if ((cfg.versaoCamera || 1) < 2) { cfg.camera = 'sistema'; cfg.versaoCamera = 2; salvarCfg(); } // volta para a câmera do celular
if ((cfg.versaoModelo || 1) < 2) { cfg.modelo = ''; cfg.versaoModelo = 2; salvarCfg(); } // passa a usar o Flash-Lite
// Quem chegou a abrir a 1.3.0 volta ao modelo e às listas anteriores
if (cfg.versaoListas === 5) {
  cfg.modeloPlanilha = 'acionamento';
  cfg.blocos = BLOCOS_PADRAO;
  cfg.especialidades = ESPECIALIDADES_PADRAO;
  cfg.versaoListas = VERSAO_LISTAS;
  salvarCfg();
}
if ((cfg.versaoListas || 1) < VERSAO_LISTAS) {
  // listas padrão novas (vindas da planilha) substituem as antigas
  cfg.especialidades = ESPECIALIDADES_PADRAO;
  cfg.blocos = BLOCOS_PADRAO;
  cfg.versaoListas = VERSAO_LISTAS;
  salvarCfg();
}

// ================= Utilidades =================
const $ = s => document.querySelector(s);
const tela = $('#tela');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const dois = n => String(n).padStart(2, '0');
const dataBR = d => `${dois(d.getDate())}/${dois(d.getMonth() + 1)}/${d.getFullYear()}`;
const horaBR = d => `${dois(d.getHours())}:${dois(d.getMinutes())}:${dois(d.getSeconds())}`;
let urls = [];
const urlDe = blob => { const u = URL.createObjectURL(blob); urls.push(u); return u; };
const liberarUrls = () => { urls.forEach(URL.revokeObjectURL); urls = []; };

let tempoAviso;
function aviso(msg, ms = 2600) {
  const a = $('#aviso');
  a.textContent = msg; a.classList.add('mostra');
  clearTimeout(tempoAviso); tempoAviso = setTimeout(() => a.classList.remove('mostra'), ms);
}

// Ordem das colunas de cada planilha
const MODELOS = {
  acionamento: [['DATA', 'data'], ['HORA', 'hora'], ['ESPECIALIDADE', 'especialidade'], ['MÉDICO', 'medico'], ['PACIENTE', 'paciente'],
    ['BLOCO', 'bloco'], ['LEITO', 'leito'], ['CIENTE', 'ciente'], ['ADMINISTRADOR', 'colaborador']],
  camed: [['DATA', 'data'], ['HORA', 'hora'], ['PACIENTE', 'paciente'], ['HOSPITAL', 'hospital'], ['BLOCO', 'bloco'], ['LEITO', 'leito'],
    ['ESPECIALIDADE', 'especialidade'], ['MÉDICO', 'medico'], ['TIPO', 'tipo'], ['COLABORADOR', 'colaborador']],
};
const colunas = () => MODELOS[cfg.modeloPlanilha] || MODELOS.acionamento;
const linhaPlanilha = p => colunas().map(([, k]) => String(p[k] ?? '').replace(/[\t\r\n]+/g, ' ').trim());
const nomeColaborador = () => cfg.modeloPlanilha === 'camed' ? 'Colaborador' : 'Administrador';
const medicosDe = esp => MEDICOS_PADRAO[esp] || [...new Set(Object.values(MEDICOS_PADRAO).flat())].sort();

const nomePasta = p => p.especialidade || 'SEM ESPECIALIDADE';

// ================= Navegação =================
let pilha = []; // telas internas para o botão voltar
let abaAtual = 'escanear';

function titulo(t, podeVoltar = false) {
  $('#titulo').textContent = t;
  $('#voltar').hidden = !podeVoltar;
}

function irAba(aba) {
  abaAtual = aba; pilha = [];
  document.querySelectorAll('.abas button').forEach(b => b.classList.toggle('ativa', b.dataset.aba === aba));
  liberarUrls();
  ({ escanear: telaInicio, planilha: telaPlanilha, pastas: telaPastas, config: telaConfig })[aba]();
  tela.scrollTop = 0;
}

function abrir(fn, ...args) {
  pilha.push(() => fn(...args));
  liberarUrls();
  fn(...args);
  tela.scrollTop = 0;
}

function voltar() {
  pilha.pop();
  const anterior = pilha[pilha.length - 1];
  liberarUrls();
  if (anterior) anterior(); else irAba(abaAtual);
}

document.querySelectorAll('.abas button').forEach(b => b.onclick = () => irAba(b.dataset.aba));
$('#voltar').onclick = voltar;

// ================= Tela inicial / Escanear =================
async function telaInicio() {
  titulo('CAMED Scan');
  const todos = await db.listar();
  const hoje = dataBR(new Date());
  const deHoje = todos.filter(p => p.data === hoje);
  const pendentes = todos.filter(p => !p.copiado).length;
  const falta = [];
  if (!cfg.colaborador) falta.push('seu nome (administrador)');
  if (cfg.modoLeitura === 'gemini' && !cfg.chave) falta.push('a chave do Gemini');

  tela.innerHTML = `
    ${falta.length ? `<div class="cartao" style="border-left:4px solid var(--amarelo)">
      <b>Falta configurar:</b> ${falta.join(' e ')}.<br>
      <button class="btn sec" style="margin-top:8px" data-ir="config">Abrir ajustes</button></div>` : ''}
    <div id="banner-atualizacao"></div>
    <button class="btn grande cheio" id="tirar">📷 Tirar foto do parecer</button>
    <div class="linha-btns" style="margin:10px 0 16px">
      <button class="btn sec" id="lote">📚 Várias de uma vez</button>
      <button class="btn sec" id="da-galeria">🖼️ Galeria</button>
    </div>
    <div class="cartao">
      <div style="display:flex;justify-content:space-between;align-items:center">
        <h2 style="margin:0">Hoje (${hoje})</h2><span class="contador">${deHoje.length}</span>
      </div>
      <div class="suave" style="margin-top:4px">${pendentes} linha(s) ainda não copiada(s) para a planilha.</div>
    </div>
    <ul class="lista" id="recentes"></ul>`;
  $('#tirar').onclick = tirarFotoUnica;
  $('#da-galeria').onclick = () => $('#galeria').click();
  $('#lote').onclick = () => abrir(telaLote);
  if (lote.length) $('#lote').textContent = `📚 Continuar lote (${lote.length})`;
  tela.querySelector('[data-ir]')?.addEventListener('click', () => irAba('config'));
  desenharItens($('#recentes'), deHoje.slice(0, 15));
  mostrarBannerAtualizacao();
}

// ---------- Atualização ----------
let ultimaBusca = null;
async function checarAtualizacao(forcar = false) {
  const agora = Date.now();
  const salvo = JSON.parse(localStorage.getItem('atualizacao') || 'null');
  if (!forcar && salvo && agora - salvo.quando < 6 * 3600e3) return salvo.info;
  const info = await buscarAtualizacao();
  localStorage.setItem('atualizacao', JSON.stringify({ quando: agora, info }));
  return info;
}

async function mostrarBannerAtualizacao() {
  const el = $('#banner-atualizacao');
  if (!el) return;
  if (!ehApp()) {
    el.innerHTML = `<div class="cartao pequeno">📱 Prefere o app instalado? <a href="${LINK_APK}">Baixar o CAMED Scan para Android (.apk)</a></div>`;
    return;
  }
  try {
    ultimaBusca = ultimaBusca || await checarAtualizacao();
    if (ultimaBusca.tem && $('#banner-atualizacao')) {
      $('#banner-atualizacao').innerHTML = `<div class="cartao" style="border-left:4px solid var(--verde)">
        <b>Nova versão ${esc(ultimaBusca.versao)} disponível</b>
        <button class="btn verde cheio" style="margin-top:8px" id="baixar-att">⬇️ Atualizar agora</button></div>`;
      $('#baixar-att').onclick = () => instalarAtualizacao(ultimaBusca);
    }
  } catch {}
}

function instalarAtualizacao(info) {
  alert('O arquivo da nova versão vai ser baixado.\n\nQuando terminar, toque nele e escolha "Atualizar". Seus pareceres continuam salvos.');
  abrirLink(info.url);
}

function desenharItens(ul, itens) {
  ul.innerHTML = itens.map(p => `
    <li class="item" data-id="${p.id}">
      <img src="${p.thumb ? urlDe(p.thumb) : ''}" alt="">
      <div class="info">
        <b>${esc(p.paciente || '(sem nome)')}</b>
        <div class="suave pequeno">${esc(p.especialidade || '—')}</div>
        <div class="suave pequeno">${esc(p.data)} ${esc(p.hora.slice(0, 5))} · ${esc(p.bloco || '')} ${p.leito ? 'Leito ' + esc(p.leito) : ''}</div>
      </div>
      ${p.copiado ? '<span class="selo">copiado</span>' : '<span class="selo pend">pendente</span>'}
    </li>`).join('');
  ul.querySelectorAll('.item').forEach(li => li.onclick = () => abrir(telaDetalhe, li.dataset.id));
}

// ---------- Fluxo da foto ----------
let fluxo = {};

// Câmera própria (sempre a traseira). Se o celular não deixar, usa a câmera do sistema.
const usarCameraDoApp = () => cfg.camera !== 'sistema' && cameraDisponivel();

async function tirarFotoUnica() {
  if (!usarCameraDoApp()) { $('#camera').click(); return; }
  try {
    const blob = await abrirCamera({ modo: 'uma' });
    if (blob) abrirFotoUnica(blob);
  } catch (e) {
    console.warn(e);
    aviso('Não consegui abrir a câmera do app. Usando a câmera do celular.');
    $('#camera').click();
  }
}

async function abrirFotoUnica(blob) {
  tela.innerHTML = '<div class="vazio-grande"><div><span class="carregando"></span></div>Abrindo foto…</div>';
  await new Promise(r => setTimeout(r, 20));
  fluxo = { fonteBlob: blob, horaFoto: new Date() };
  try {
    fluxo.fonte = await scan.carregarImagem(blob);
    fluxo.cantos = scan.detectarCantos(fluxo.fonte);
    abrir(telaRecorte);
  } catch (err) {
    console.error(err); aviso('Não consegui abrir a foto.'); irAba('escanear');
  }
}

for (const id of ['#camera', '#galeria']) {
  $(id).addEventListener('change', e => {
    const f = e.target.files[0];
    e.target.value = '';
    if (f) abrirFotoUnica(f);
  });
}

function telaRecorte() {
  titulo('Ajustar bordas', true);
  tela.innerHTML = `
    <p class="suave" style="margin-top:0">Arraste os cantos azuis até as pontas do papel.</p>
    <div class="recorte" id="rec"><canvas id="rc"></canvas><svg id="rs"></svg></div>
    <div class="linha-btns" style="margin-top:12px">
      <button class="btn sec" id="tudo">Foto inteira</button>
      <button class="btn sec" id="auto">Detectar</button>
    </div>
    <button class="btn cheio" style="margin-top:10px" id="ok">Continuar ✓</button>`;
  const caixa = $('#rec'), cv = $('#rc'), svg = $('#rs');
  const F = fluxo.fonte;
  const k = Math.min(1, 1000 / Math.max(F.width, F.height));
  cv.width = F.width * k; cv.height = F.height * k;
  cv.getContext('2d').drawImage(F, 0, 0, cv.width, cv.height);
  const maxAlt = window.innerHeight * 0.62;
  caixa.style.maxWidth = Math.min(caixa.parentElement.clientWidth, maxAlt * F.width / F.height) + 'px';
  svg.setAttribute('viewBox', `0 0 ${F.width} ${F.height}`);

  const alcas = fluxo.cantos.map((_, i) => {
    const a = document.createElement('div'); a.className = 'alca'; caixa.appendChild(a);
    a.addEventListener('pointerdown', ev => {
      a.setPointerCapture(ev.pointerId);
      const mover = e2 => {
        const r = caixa.getBoundingClientRect();
        const x = Math.max(0, Math.min(1, (e2.clientX - r.left) / r.width)) * F.width;
        const y = Math.max(0, Math.min(1, (e2.clientY - r.top) / r.height)) * F.height;
        fluxo.cantos[i] = { x, y }; desenhar();
      };
      const soltar = () => { a.removeEventListener('pointermove', mover); a.removeEventListener('pointerup', soltar); };
      a.addEventListener('pointermove', mover); a.addEventListener('pointerup', soltar);
    });
    return a;
  });
  function desenhar() {
    fluxo.cantos.forEach((c, i) => { alcas[i].style.left = (c.x / F.width * 100) + '%'; alcas[i].style.top = (c.y / F.height * 100) + '%'; });
    const pts = fluxo.cantos.map(c => `${c.x},${c.y}`).join(' ');
    const sw = Math.max(F.width, F.height) / 250;
    svg.innerHTML = `<polygon points="${pts}" fill="rgba(47,91,211,.12)" stroke="#2f5bd3" stroke-width="${sw}"/>`;
  }
  desenhar();
  $('#tudo').onclick = () => { fluxo.cantos = [{ x: 0, y: 0 }, { x: F.width, y: 0 }, { x: F.width, y: F.height }, { x: 0, y: F.height }]; desenhar(); };
  $('#auto').onclick = () => { fluxo.cantos = scan.detectarCantos(F); desenhar(); };
  $('#ok').onclick = async () => {
    $('#ok').disabled = true; $('#ok').innerHTML = '<span class="carregando"></span> Processando…';
    await new Promise(r => setTimeout(r, 30));
    fluxo.recortado = scan.recortar(F, fluxo.cantos);
    fluxo.filtro = fluxo.filtro || 'nitido';
    fluxo._cache = null;
    if (fluxo.dados) {
      // só ajustou as bordas de um parecer já lido: mantém os dados
      if (fluxo.doLote) {
        fluxo.recBlob = await scan.paraBlob(fluxo.recortado, 0.88);
        URL.revokeObjectURL(fluxo.thumbUrl);
        fluxo.thumbUrl = URL.createObjectURL(await scan.miniatura(montarFinal()));
      }
      fluxo.fonte = null;
      voltar();
      return;
    }
    fluxo.rotacao = scan.textoEstaDeitado(filtrado(fluxo)) ? 90 : 0;
    fluxo.dados = novoRegistro();
    fluxo.tocados = new Set();
    fluxo.tentouVirar = false;
    abrir(telaRevisao);
    lerDados();
  };
}

function novoRegistro(d = fluxo.horaFoto || new Date()) {
  return {
    id: 'p' + d.getTime() + Math.random().toString(36).slice(2, 6),
    criadoEm: d.getTime(),
    data: dataBR(d), hora: horaBR(d),
    paciente: '', hospital: cfg.hospital, bloco: '', leito: '',
    especialidade: '', medico: '', tipo: cfg.tipo, colaborador: cfg.colaborador, ciente: cfg.ciente,
    copiado: false,
  };
}

// Guarda o resultado do filtro: girar não precisa filtrar de novo.
function filtrado(f) {
  if (!f._cache || f._cache.rec !== f.recortado || f._cache.filtro !== f.filtro) {
    f._cache = { rec: f.recortado, filtro: f.filtro, canvas: scan.aplicarFiltro(f.recortado, f.filtro) };
  }
  return f._cache.canvas;
}

function montarFinal() {
  fluxo.final = scan.girar(filtrado(fluxo), fluxo.rotacao);
  return fluxo.final;
}

async function ajustarBordas() {
  if (!fluxo.fonte) {
    if (!fluxo.fonteBlob) { aviso('A foto original não está mais disponível.'); return; }
    fluxo.fonte = await scan.carregarImagem(fluxo.fonteBlob);
  }
  if (!fluxo.cantos) fluxo.cantos = scan.detectarCantos(fluxo.fonte);
  abrir(telaRecorte);
}

function formularioHTML(p) {
  const dl = (id, lista) => `<datalist id="${id}">${lista.map(o => `<option value="${esc(o)}">`).join('')}</datalist>`;
  return `
    <label class="campo"><span>Paciente</span><input type="text" name="paciente" value="${esc(p.paciente)}" autocapitalize="characters"></label>
    <label class="campo"><span>Especialidade (pasta)</span><input type="text" name="especialidade" list="dl-esp" value="${esc(p.especialidade)}" autocapitalize="characters"><div class="alerta" data-alerta="especialidade"></div></label>
    <div class="dupla">
      <label class="campo"><span>Bloco</span><input type="text" name="bloco" list="dl-bloco" value="${esc(p.bloco)}" autocapitalize="characters"><div class="alerta" data-alerta="bloco"></div></label>
      <label class="campo"><span>Leito</span><input type="text" name="leito" value="${esc(p.leito)}"></label>
    </div>
    <div class="dupla">
      <label class="campo"><span>Data</span><input type="text" name="data" value="${esc(p.data)}" inputmode="numeric"></label>
      <label class="campo"><span>Hora</span><input type="text" name="hora" value="${esc(p.hora)}" inputmode="numeric"></label>
    </div>
    ${cfg.modeloPlanilha === 'camed' ? `<div class="dupla">
      <label class="campo"><span>Hospital</span><input type="text" name="hospital" list="dl-hosp" value="${esc(p.hospital)}" autocapitalize="characters"></label>
      <label class="campo"><span>Tipo</span><input type="text" name="tipo" value="${esc(p.tipo)}" autocapitalize="characters"></label>
    </div>` : ''}
    <label class="campo"><span>Médico (pode deixar em branco)</span><input type="text" name="medico" list="dl-med" value="${esc(p.medico)}" autocapitalize="characters"></label>
    <div class="dupla">
      ${cfg.modeloPlanilha === 'camed' ? '' : `<label class="campo"><span>Ciente</span><input type="text" name="ciente" list="dl-ciente" value="${esc(p.ciente ?? '')}" autocapitalize="characters"></label>`}
      <label class="campo"><span>${nomeColaborador()}</span><input type="text" name="colaborador" value="${esc(p.colaborador)}" autocapitalize="characters"></label>
    </div>
    ${dl('dl-esp', cfg.especialidades)}${dl('dl-bloco', cfg.blocos)}${dl('dl-hosp', cfg.hospitais)}${dl('dl-ciente', ['CIENTE', 'NÃO CIENTE'])}
    <datalist id="dl-med">${medicosDe(p.especialidade).map(o => `<option value="${esc(o)}">`).join('')}</datalist>`;
}

const MAIUSCULAS = new Set(['paciente', 'especialidade', 'bloco', 'hospital', 'tipo', 'medico', 'colaborador', 'ciente']);

function ligarFormulario(raiz, p, aoMudar) {
  const checar = nome => {
    const lista = nome === 'especialidade' ? cfg.especialidades : cfg.blocos;
    const el = raiz.querySelector(`[data-alerta="${nome}"]`);
    if (!el) return;
    el.textContent = p[nome] && !lista.includes(p[nome]) ? '⚠ Não está igual à lista da planilha' : '';
  };
  raiz.querySelectorAll('input[name]').forEach(inp => {
    inp.addEventListener('input', () => {
      p[inp.name] = MAIUSCULAS.has(inp.name) ? inp.value.toUpperCase() : inp.value;
      aoMudar?.(inp.name);
      checar(inp.name);
    });
    inp.addEventListener('blur', () => { inp.value = p[inp.name] ?? ''; });
  });
  const atualizarMedicos = () => {
    const dl = raiz.querySelector('#dl-med');
    if (dl) dl.innerHTML = medicosDe(p.especialidade).map(o => `<option value="${esc(o)}">`).join('');
  };
  raiz.querySelector('[name=especialidade]')?.addEventListener('input', atualizarMedicos);
  checar('especialidade'); checar('bloco');
  return () => {
    atualizarMedicos();
    raiz.querySelectorAll('input[name]').forEach(inp => { inp.value = p[inp.name] ?? ''; });
    checar('especialidade'); checar('bloco');
  };
}

function telaRevisao() {
  titulo('Conferir parecer', true);
  const p = fluxo.dados;
  tela.innerHTML = `
    <img class="previa" id="prev" alt="Parecer escaneado">
    <div class="chips" id="filtros">
      <button class="chip" data-f="nitido">Nítido P&amp;B</button>
      <button class="chip" data-f="cor">Cor</button>
      <button class="chip" data-f="original">Original</button>
      <button class="chip" data-g="-90">⟲</button>
      <button class="chip" data-g="90">⟳</button>
      ${fluxo.fonteBlob || fluxo.fonte ? '<button class="chip" id="bordas">✂️ Bordas</button>' : ''}
    </div>
    <div class="cartao">
      <div class="ia-status" id="ia"></div>
      <div id="form">${formularioHTML(p)}</div>
    </div>
    <div class="linha-btns">
      <button class="btn sec" id="salvar">💾 Salvar</button>
      <button class="btn verde" id="enviar">📤 Salvar e enviar</button>
    </div>
    <button class="btn sec cheio" style="margin-top:8px" id="releer">🔄 Ler de novo</button>`;
  fluxo.atualizarForm = ligarFormulario($('#form'), p, nome => fluxo.tocados.add(nome));
  const mostrar = () => {
    montarFinal();
    $('#prev').src = fluxo.final.toDataURL('image/jpeg', 0.7);
    document.querySelectorAll('#filtros [data-f]').forEach(b => b.classList.toggle('ativo', b.dataset.f === fluxo.filtro));
  };
  mostrar();
  fluxo.mostrar = mostrar;
  document.querySelectorAll('#filtros [data-f]').forEach(b => b.onclick = () => { fluxo.filtro = b.dataset.f; mostrar(); });
  document.querySelectorAll('#filtros [data-g]').forEach(b => b.onclick = () => { fluxo.rotacao = (fluxo.rotacao + +b.dataset.g + 360) % 360; mostrar(); });
  $('#releer').onclick = () => { fluxo.tocados.clear(); lerDados(); };
  $('#bordas')?.addEventListener('click', ajustarBordas);
  $('#salvar').onclick = () => salvarFluxo(false);
  $('#enviar').onclick = () => salvarFluxo(true);
  statusIA(fluxo.statusIA || ['', '']);
}

function statusIA([classe, html]) {
  fluxo.statusIA = [classe, html];
  const el = $('#ia');
  if (!el) return;
  el.className = 'ia-status ' + classe;
  el.innerHTML = html;
  el.hidden = !html;
}

async function lerDados() {
  if (cfg.modoLeitura === 'manual') { statusIA(['', 'Leitura automática desligada. Preencha os campos.']); return; }
  if (cfg.modoLeitura === 'gemini' && !cfg.chave) { statusIA(['erro', 'Sem chave do Gemini. Preencha à mão ou configure em Ajustes.']); return; }
  statusIA(['', '<span class="carregando"></span> Lendo o parecer…']);
  const inicio = performance.now();
  try {
    const canvas = fluxo.final || montarFinal();
    const r = await lerParecer(canvas, msg => statusIA(['', `<span class="carregando"></span> ${esc(msg)}`]));
    if (r.de_cabeca_para_baixo && !fluxo.tentouVirar) {
      fluxo.tentouVirar = true;
      fluxo.rotacao = (fluxo.rotacao + 180) % 360;
      fluxo.mostrar?.();
      return lerDados();
    }
    aplicarLeitura(r);
    const seg = ((performance.now() - inicio) / 1000).toFixed(1).replace('.', ',');
    statusIA(['ok', `✓ Dados lidos em ${seg} s. Confira antes de salvar.`]);
  } catch (err) {
    console.error(err);
    statusIA(['erro', esc(err.message || 'Não consegui ler.') + ' Preencha à mão se precisar.']);
  }
}

// Lê com a IA escolhida. Se a especialidade não vier lendo só o topo,
// tenta mais uma vez com a página inteira.
async function lerParecer(canvas, aoStatus) {
  if (cfg.modoLeitura !== 'gemini') return lerNoCelular(canvas);
  const r = await lerComGemini(canvas, cfg, aoStatus);
  if (r._modelo && r._modelo !== cfg.modelo) { cfg.modelo = r._modelo; salvarCfg(); }
  if (cfg.soTopo && !r.de_cabeca_para_baixo && !(r.especialidade_lida || '').trim()) {
    aoStatus?.('Procurando a especialidade na página inteira…');
    try {
      const r2 = await lerComGemini(canvas, { ...cfg, soTopo: false }, aoStatus);
      for (const [k, v] of Object.entries(r2)) if (v && !String(r[k] ?? '').trim()) r[k] = v;
    } catch (e) { console.warn(e); }
  }
  return r;
}

function aplicarLeitura(r, alvo = fluxo) {
  const p = alvo.dados;
  const esp = melhorOpcao(r.especialidade_lida, cfg.especialidades, 0.99) || melhorOpcao(r.especialidade, cfg.especialidades, 0.8) || melhorOpcao(r.especialidade_lida, cfg.especialidades)
    || (r.especialidade_lida || '').toUpperCase().trim();
  const espFinal = regraCardiologia(r.especialidade_lida, esp, cfg.especialidades);
  const bloco = melhorBloco(r.bloco, cfg.blocos) || melhorBloco(r.setor_lido, cfg.blocos) || '';
  const novos = {
    paciente: (r.paciente || '').toUpperCase().replace(/\s+/g, ' ').trim(),
    especialidade: espFinal,
    bloco,
    leito: (r.leito || '').trim(),
  };
  for (const [k, v] of Object.entries(novos)) if (!alvo.tocados.has(k) && v) p[k] = v;
  if (alvo === fluxo) fluxo.atualizarForm?.();
}

async function salvarFluxo(enviar) {
  const p = fluxo.dados;
  if (!p.paciente) { aviso('Coloque o nome do paciente.'); return; }
  const botoes = tela.querySelectorAll('.btn');
  botoes.forEach(b => b.disabled = true);
  try {
    const final = montarFinal();
    p.img = await scan.paraBlob(final);
    p.thumb = await scan.miniatura(final);
    p.w = final.width; p.h = final.height;
    await db.salvar(p);
    await copiaNoCelular(p);
    aviso(`Salvo na pasta ${nomePasta(p)}`);
    if (enviar) await compartilhar(p);
    if (fluxo.doLote) { tirarDoLote(fluxo); voltar(); return; }
    irAba('escanear');
  } catch (err) {
    console.error(err); aviso('Erro ao salvar: ' + err.message);
    botoes.forEach(b => b.disabled = false);
  }
}

// No app: guarda também um PDF em Documentos/CAMED Scan/ESPECIALIDADE
async function copiaNoCelular(p) {
  if (!ehApp()) return;
  try {
    let { w, h } = p;
    if (!w) { const c = await scan.blobParaCanvas(p.img); w = c.width; h = c.height; }
    const pdf = await jpegParaPdf(p.img, w, h);
    const antigo = p.arquivo;
    p.arquivo = await salvarNoCelular(pdf, p);
    if (antigo && antigo !== p.arquivo) await apagarDoCelular(antigo);
    await db.salvar(p);
  } catch (e) {
    console.error(e);
    aviso('Salvo no app, mas não consegui criar a cópia na pasta Documentos.');
  }
}

async function compartilhar(p) {
  if (!p.img) p = await db.pegar(p.id);
  const base = `PARECER - ${p.especialidade || 'SEM ESPECIALIDADE'} - ${p.paciente}`.replace(/[\\/:*?"<>|]+/g, ' ').slice(0, 90).trim();
  let arquivo;
  if (cfg.formatoEnvio === 'imagem') {
    arquivo = new File([p.img], base + '.jpg', { type: 'image/jpeg' });
  } else {
    let { w, h } = p;
    if (!w) { const c = await scan.blobParaCanvas(p.img); w = c.width; h = c.height; }
    arquivo = new File([await jpegParaPdf(p.img, w, h)], base + '.pdf', { type: 'application/pdf' });
  }
  if (ehApp()) {
    try { await compartilharNoApp(arquivo, arquivo.name, base); }
    catch (e) { if (!/cancel/i.test(e.message || '')) aviso('Não consegui compartilhar.'); }
    return;
  }
  if (navigator.canShare && navigator.canShare({ files: [arquivo] })) {
    try { await navigator.share({ files: [arquivo], title: base }); }
    catch (e) { if (e.name !== 'AbortError') aviso('Não consegui compartilhar.'); }
  } else {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(arquivo); a.download = arquivo.name; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    aviso('Arquivo baixado. Envie pelo WhatsApp.');
  }
}

// ================= Lote: várias fotos de uma vez =================
// Cada foto é recortada sozinha e lida pela IA em fila. Depois é só conferir e salvar.
const lote = [];
let filaRodando = false;

function telaLote() {
  titulo(`Lote (${lote.length})`, true);
  const prontos = lote.filter(i => i.estado === 'ok' && i.dados.paciente).length;
  tela.innerHTML = `
    <div class="linha-btns">
      <button class="btn" id="l-cam">📷 Tirar fotos</button>
      <button class="btn sec" id="l-gal">🖼️ Galeria (várias)</button>
    </div>
    <p class="suave pequeno">Tire uma foto atrás da outra. O app recorta e lê cada uma sozinho. Toque num parecer para conferir ou corrigir.</p>
    <ul class="lista" id="l-itens"></ul>
    ${lote.length ? `<button class="btn verde cheio" id="l-salvar" ${prontos ? '' : 'disabled'}>💾 Salvar ${prontos} pronto(s)</button>
      <button class="btn perigo cheio" style="margin-top:8px" id="l-limpar">Descartar lote</button>` : '<div class="vazio-grande"><div>📚</div>Nenhuma foto ainda.</div>'}`;
  $('#l-cam').onclick = async () => {
    if (!usarCameraDoApp()) { $('#camera-lote').click(); return; }
    try {
      cameraAberta = true;
      await abrirCamera({ modo: 'lote', aoFoto: blob => { adicionarAoLote(blob); }, aoFechar: () => { cameraAberta = false; telaLote(); } });
    } catch (e) {
      console.warn(e);
      aviso('Não consegui abrir a câmera do app. Usando a câmera do celular.');
      $('#camera-lote').click();
    }
  };
  $('#l-gal').onclick = () => $('#galeria-lote').click();
  const ul = $('#l-itens');
  ul.innerHTML = lote.map((it, n) => {
    const p = it.dados;
    const st = { preparando: '<span class="carregando"></span> recortando…', fila: '⏳ na fila', lendo: '<span class="carregando"></span> lendo…', ok: p.paciente ? '✓ lido' : '⚠ sem nome', erro: '⚠ ' + esc(it.msg || 'erro') }[it.estado];
    return `<li class="item" data-i="${n}">
      <img src="${it.thumbUrl || ''}" alt="">
      <div class="info"><b>${esc(p.paciente || 'Parecer ' + (n + 1))}</b>
        <div class="suave pequeno">${esc(p.especialidade || '—')} · ${esc(p.bloco || '')} ${p.leito ? 'Leito ' + esc(p.leito) : ''}</div>
        <div class="pequeno">${st}</div></div></li>`;
  }).join('');
  ul.querySelectorAll('[data-i]').forEach(li => li.onclick = () => abrirItemLote(lote[+li.dataset.i]));
  $('#l-salvar')?.addEventListener('click', salvarLote);
  $('#l-limpar')?.addEventListener('click', () => {
    if (!confirm('Descartar todas as fotos do lote que ainda não foram salvas?')) return;
    lote.forEach(i => i.thumbUrl && URL.revokeObjectURL(i.thumbUrl));
    lote.length = 0; telaLote();
  });
}

const naTelaLote = () => $('#titulo').textContent.startsWith('Lote');
const redesenharLote = () => { if (naTelaLote()) telaLote(); };

for (const id of ['#camera-lote', '#galeria-lote']) {
  $(id).addEventListener('change', async e => {
    const arquivos = [...e.target.files];
    e.target.value = '';
    for (const f of arquivos) adicionarAoLote(f);
  });
}

// A foto entra na lista na hora; o recorte e o filtro são feitos em fila, sem travar a câmera.
let processando = false;
let cameraAberta = false; // com a câmera aberta, o recorte espera (o disparo fica rápido)
async function adicionarAoLote(arquivo) {
  const hora = new Date(arquivo.lastModified && Date.now() - arquivo.lastModified < 86400e3 ? arquivo.lastModified : Date.now());
  const it = {
    doLote: true, fonteBlob: arquivo, filtro: 'nitido', rotacao: 0,
    horaFoto: hora, dados: novoRegistro(hora), tocados: new Set(), estado: 'preparando', thumbUrl: '',
  };
  lote.push(it);
  try {
    const bmp = await createImageBitmap(arquivo, { resizeWidth: 160, resizeQuality: 'low' });
    const c = scan.novoCanvas(bmp.width, bmp.height); c.getContext('2d').drawImage(bmp, 0, 0);
    it.thumbUrl = c.toDataURL('image/jpeg', 0.6);
  } catch {}
  redesenharLote();
  prepararFila();
}

async function prepararFila() {
  if (processando) return;
  processando = true;
  try {
    let it;
    while ((it = lote.find(i => i.estado === 'preparando'))) {
      while (cameraAberta) await new Promise(r => setTimeout(r, 300));
      try {
        await new Promise(r => setTimeout(r, 0));
        const fonte = await scan.carregarImagem(it.fonteBlob);
        it.cantos = scan.detectarCantos(fonte);
        it.recortado = scan.recortar(fonte, it.cantos);
        it.rotacao = scan.textoEstaDeitado(filtrado(it)) ? 90 : 0;
        it.recBlob = await scan.paraBlob(it.recortado, 0.88);
        it.thumbUrl = URL.createObjectURL(await scan.miniatura(scan.girar(filtrado(it), it.rotacao)));
        it.estado = 'fila';
      } catch (err) {
        console.error(err); it.estado = 'erro'; it.msg = 'não consegui abrir a foto';
      }
      redesenharLote();
      rodarFila();
    }
  } finally { processando = false; }
}

async function canvasFinalDe(it) {
  if (!it.recortado) it.recortado = await scan.blobParaCanvas(it.recBlob);
  return scan.girar(filtrado(it), it.rotacao);
}

// Lê até 2 pareceres ao mesmo tempo com a IA.
let leiturasAtivas = 0;
function rodarFila() {
  while (leiturasAtivas < 2) {
    const it = lote.find(i => i.estado === 'fila');
    if (!it) return;
    if (cfg.modoLeitura === 'manual' || (cfg.modoLeitura === 'gemini' && !cfg.chave)) { it.estado = 'ok'; redesenharLote(); continue; }
    it.estado = 'lendo';
    leiturasAtivas++;
    lerItem(it).finally(() => { leiturasAtivas--; rodarFila(); });
  }
}

async function lerItem(it) {
  redesenharLote();
  try {
    let r = await lerParecer(await canvasFinalDe(it));
    if (r.de_cabeca_para_baixo) {
      it.rotacao = (it.rotacao + 180) % 360;
      r = await lerParecer(await canvasFinalDe(it));
      if (it.thumbUrl.startsWith('blob:')) URL.revokeObjectURL(it.thumbUrl);
      it.thumbUrl = URL.createObjectURL(await scan.miniatura(await canvasFinalDe(it)));
    }
    aplicarLeitura(r, it);
    it.estado = 'ok'; it.statusIA = ['ok', '✓ Dados lidos. Confira antes de salvar.'];
  } catch (err) {
    it.estado = 'erro'; it.msg = err.message; it.statusIA = ['erro', esc(err.message) + ' Preencha à mão se precisar.'];
  }
  if (fluxo === it) statusIA(it.statusIA); else { it.recortado = null; it._cache = null; } // libera memória
  redesenharLote();
}

async function abrirItemLote(it) {
  if (it.estado === 'preparando') { aviso('Ainda preparando esta foto…'); return; }
  if (!it.recortado) it.recortado = await scan.blobParaCanvas(it.recBlob);
  fluxo = it;
  if (it.estado === 'lendo' || it.estado === 'fila') it.statusIA = ['', 'Ainda lendo este parecer… você já pode preencher.'];
  abrir(telaRevisao);
}

function tirarDoLote(it) {
  const n = lote.indexOf(it);
  if (n >= 0) { lote.splice(n, 1); if (it.thumbUrl?.startsWith('blob:')) URL.revokeObjectURL(it.thumbUrl); }
}

async function salvarLote() {
  const prontos = lote.filter(i => i.estado === 'ok' && i.dados.paciente);
  const btn = $('#l-salvar'); if (btn) { btn.disabled = true; btn.innerHTML = '<span class="carregando"></span> Salvando…'; }
  let n = 0;
  for (const it of prontos) {
    try {
      const final = await canvasFinalDe(it);
      const p = it.dados;
      p.img = await scan.paraBlob(final); p.thumb = await scan.miniatura(final);
      p.w = final.width; p.h = final.height;
      await db.salvar(p); await copiaNoCelular(p);
      it.recortado = null; tirarDoLote(it); n++;
    } catch (e) { console.error(e); }
  }
  aviso(`${n} parecer(es) salvos nas pastas.` + (lote.length ? ` ${lote.length} ainda precisam de conferência.` : ''));
  if (lote.length) telaLote(); else voltar();
}

// ================= Planilha =================
let filtroPlanilha = 'pendentes';

async function telaPlanilha() {
  titulo('Planilha do plantão');
  const todos = await db.listar();
  const hoje = dataBR(new Date());
  const linhas = todos.filter(p =>
    filtroPlanilha === 'pendentes' ? !p.copiado : filtroPlanilha === 'hoje' ? p.data === hoje : true
  ).sort((a, b) => a.criadoEm - b.criadoEm);

  tela.innerHTML = `
    <div class="chips">
      <button class="chip" data-fp="pendentes">Não copiados</button>
      <button class="chip" data-fp="hoje">Hoje</button>
      <button class="chip" data-fp="todos">Todos</button>
    </div>
    ${linhas.length ? `
    <button class="btn cheio verde" id="copiar">📋 Copiar ${linhas.length} linha(s)</button>
    <p class="suave pequeno">No Google Sheets, clique na 1ª célula vazia da coluna <b>DATA</b> e cole com <b>Ctrl+Shift+V</b>.</p>
    <div class="tabela-wrap"><table>
      <thead><tr>${colunas().map(([c]) => `<th>${c}</th>`).join('')}</tr></thead>
      <tbody>${linhas.map(p => `<tr data-id="${p.id}" class="${p.copiado ? 'copiado' : ''}">${linhaPlanilha(p).map(v => v ? `<td>${esc(v)}</td>` : '<td class="vazio">—</td>').join('')}</tr>`).join('')}</tbody>
    </table></div>
    <p class="suave pequeno">Toque numa linha para editar (ex.: colocar o médico).</p>`
    : `<div class="vazio-grande"><div>✅</div>Nada ${filtroPlanilha === 'pendentes' ? 'pendente para copiar' : 'por aqui'}.</div>`}`;

  tela.querySelectorAll('[data-fp]').forEach(b => {
    b.classList.toggle('ativo', b.dataset.fp === filtroPlanilha);
    b.onclick = () => { filtroPlanilha = b.dataset.fp; telaPlanilha(); };
  });
  tela.querySelectorAll('tr[data-id]').forEach(tr => tr.onclick = () => abrir(telaDetalhe, tr.dataset.id));
  const btn = $('#copiar');
  if (btn) btn.onclick = async () => {
    const tsv = linhas.map(p => linhaPlanilha(p).join('\t')).join('\n');
    await copiarTexto(tsv);
    aviso(`${linhas.length} linha(s) copiada(s)!`);
    const pend = linhas.filter(p => !p.copiado);
    if (pend.length && confirm(`Marcar ${pend.length} linha(s) como já copiada(s)? Assim elas saem de "Não copiados".`)) {
      await db.marcarCopiados(pend.map(p => p.id));
      telaPlanilha();
    }
  };
}

// ================= Pastas =================
let busca = '';

async function telaPastas() {
  titulo('Pastas');
  const todos = await db.listar();
  tela.innerHTML = `
    <input type="search" id="busca" placeholder="🔎 Buscar paciente em todas as pastas" value="${esc(busca)}">
    <div style="height:12px"></div>
    <ul class="lista" id="res"></ul>`;
  const desenhar = () => {
    liberarUrls();
    const ul = $('#res');
    if (busca.trim()) {
      const q = normalizar(busca);
      const achados = todos.filter(p => normalizar(`${p.paciente} ${p.leito} ${p.bloco}`).includes(q));
      if (!achados.length) { ul.innerHTML = '<div class="vazio-grande">Nenhum paciente encontrado.</div>'; return; }
      desenharItens(ul, achados);
      return;
    }
    const pastas = new Map();
    for (const p of todos) {
      const n = nomePasta(p);
      if (!pastas.has(n)) pastas.set(n, { n, qtd: 0, ultimo: p });
      pastas.get(n).qtd++;
    }
    if (!pastas.size) { ul.innerHTML = '<div class="vazio-grande"><div>📁</div>Nenhum parecer salvo ainda.</div>'; return; }
    ul.innerHTML = [...pastas.values()].sort((a, b) => a.n.localeCompare(b.n)).map(f => `
      <li class="item" data-pasta="${esc(f.n)}">
        <div class="pasta-ic">📁</div>
        <div class="info"><b>${esc(f.n)}</b><div class="suave pequeno">Último: ${esc(f.ultimo.data)} ${esc(f.ultimo.hora.slice(0, 5))}</div></div>
        <span class="contador">${f.qtd}</span>
      </li>`).join('');
    ul.querySelectorAll('[data-pasta]').forEach(li => li.onclick = () => abrir(telaPasta, li.dataset.pasta));
  };
  $('#busca').oninput = e => { busca = e.target.value; desenhar(); };
  desenhar();
}

async function telaPasta(nome) {
  titulo(nome, true);
  const itens = (await db.listar()).filter(p => nomePasta(p) === nome);
  tela.innerHTML = '<ul class="lista" id="itens"></ul>';
  if (!itens.length) { tela.innerHTML = '<div class="vazio-grande">Pasta vazia.</div>'; return; }
  desenharItens($('#itens'), itens);
}

async function telaDetalhe(id) {
  const p = await db.pegar(id);
  if (!p) { voltar(); return; }
  titulo(p.paciente || 'Parecer', true);
  tela.innerHTML = `
    <a href="${urlDe(p.img)}" target="_blank"><img class="previa" src="${urlDe(p.img)}" alt="Parecer"></a>
    <div class="cartao" style="margin-top:12px">
      <div style="margin-bottom:10px">${p.copiado ? '<span class="selo">já copiado para a planilha</span>' : '<span class="selo pend">ainda não copiado</span>'}</div>
      <div id="form">${formularioHTML(p)}</div>
      <label class="campo" style="display:flex;gap:8px;align-items:center"><input type="checkbox" id="copiado" ${p.copiado ? 'checked' : ''}> <span style="margin:0">Já copiado para a planilha</span></label>
    </div>
    <div class="linha-btns">
      <button class="btn" id="salvar">💾 Salvar</button>
      <button class="btn verde" id="enviar">📤 Enviar</button>
    </div>
    <div class="linha-btns" style="margin-top:8px">
      <button class="btn sec" id="copiar1">📋 Copiar esta linha</button>
      <button class="btn perigo" id="excluir">🗑️ Excluir</button>
    </div>`;
  ligarFormulario($('#form'), p);
  $('#copiado').onchange = e => { p.copiado = e.target.checked; };
  $('#salvar').onclick = async () => { await db.salvar(p); await copiaNoCelular(p); aviso('Alterações salvas'); voltar(); };
  $('#enviar').onclick = async () => { await db.salvar(p); compartilhar(p); };
  $('#copiar1').onclick = async () => { await copiarTexto(linhaPlanilha(p).join('\t')); aviso('Linha copiada'); };
  $('#excluir').onclick = async () => {
    if (!confirm(`Excluir o parecer de ${p.paciente}? Não dá para desfazer.`)) return;
    await apagarDoCelular(p.arquivo); await db.apagar(p.id); aviso('Excluído'); voltar();
  };
}

// ================= Configurações =================
async function telaConfig() {
  titulo('Ajustes');
  let uso = '';
  try {
    const e = await navigator.storage.estimate();
    uso = `${(e.usage / 1048576).toFixed(1)} MB usados`;
  } catch {}
  const qtd = (await db.listar()).length;
  tela.innerHTML = `
    <div class="cartao">
      <h2>Plantão</h2>
      <label class="campo"><span>Modelo da planilha (ordem das colunas ao copiar)</span>
        <select id="c-modelo">
          <option value="acionamento">Acionamento Parecer: Data, Hora, Especialidade, Médico, Paciente, Bloco, Leito, Ciente, Administrador</option>
          <option value="camed">CAMED Escala: Data, Hora, Paciente, Hospital, Bloco, Leito, Especialidade, Médico, Tipo, Colaborador</option>
        </select></label>
      <label class="campo"><span>Seu nome (coluna ADMINISTRADOR / COLABORADOR)</span><input type="text" id="c-colab" value="${esc(cfg.colaborador)}" autocapitalize="characters" placeholder="Ex.: YURY ALEXANDRO"></label>
      <label class="campo"><span>Hospital padrão (pode deixar vazio)</span><input type="text" id="c-hosp" list="dl-h" value="${esc(cfg.hospital)}" autocapitalize="characters"></label>
      <datalist id="dl-h">${cfg.hospitais.map(h => `<option value="${esc(h)}">`).join('')}</datalist>
      <label class="campo"><span>Ciente padrão</span><input type="text" id="c-ciente" list="dl-ci" value="${esc(cfg.ciente)}" autocapitalize="characters"></label>
      <datalist id="dl-ci"><option value="CIENTE"><option value="NÃO CIENTE"></datalist>
      <label class="campo"><span>Tipo padrão (modelo CAMED)</span><input type="text" id="c-tipo" value="${esc(cfg.tipo)}" autocapitalize="characters"></label>
    </div>

    <div class="cartao">
      <h2>Leitura automática</h2>
      <label class="campo"><span>Quem lê o parecer</span>
        <select id="c-modo">
          <option value="gemini">IA do Google (Gemini) – mais precisa</option>
          <option value="celular">No próprio celular – nada sai do aparelho</option>
          <option value="manual">Desligada – preencho à mão</option>
        </select></label>
      <div id="bloco-gemini">
        <label class="campo"><span>Chave do Gemini</span><input type="password" id="c-chave" value="${esc(cfg.chave)}" autocomplete="off" placeholder="Cole aqui a chave"></label>
        <button class="btn sec" id="testar">Testar chave</button>
        <span class="suave pequeno" id="teste-res">${cfg.modelo ? 'Modelo: ' + esc(cfg.modelo) : ''}</span>
        <details style="margin-top:10px"><summary class="suave">Como conseguir a chave (grátis)</summary>
          <ol class="passos">
            <li>Abra <a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener">aistudio.google.com/apikey</a> e entre com sua conta Google.</li>
            <li>Toque em <b>Criar chave de API</b> (Create API key).</li>
            <li>Copie a chave e cole no campo acima.</li>
            <li><b>Privacidade:</b> no plano gratuito o Google pode usar o que é enviado para melhorar os produtos. Ativando o faturamento (cadastrar cartão) no projeto, o uso passa a contar como pago e os dados não são usados. O custo pelo volume de pareceres é de centavos.</li>
          </ol></details>
        <label class="campo" style="display:flex;gap:8px;align-items:center;margin-top:10px"><input type="checkbox" id="c-topo" ${cfg.soTopo ? 'checked' : ''}><span style="margin:0">Enviar só a parte de cima do parecer (cabeçalho)</span></label>
      </div>
    </div>

    <div class="cartao">
      <h2>Câmera</h2>
      <label class="campo"><span>Qual câmera usar</span>
        <select id="c-cam">
          <option value="sistema">Câmera do celular (melhor qualidade)</option>
          <option value="app">Câmera do app (experimental)</option>
        </select></label>
      <p class="suave pequeno" style="margin:0">Na câmera do celular, se abrir a frontal, troque para a traseira uma vez: ela passa a abrir assim.</p>
    </div>

    <div class="cartao">
      <h2>Envio</h2>
      <label class="campo"><span>Formato para WhatsApp</span>
        <select id="c-env"><option value="pdf">PDF</option><option value="imagem">Imagem (JPG)</option></select></label>
    </div>

    <div class="cartao">
      <h2>Listas da planilha</h2>
      <p class="suave pequeno" style="margin-top:0">Cole uma opção por linha, exatamente como está nas listas suspensas da planilha. Pode copiar a coluna inteira do Google Sheets e colar aqui.</p>
      <label class="campo"><span>Especialidades (${cfg.especialidades.length})</span><textarea id="c-esp">${esc(cfg.especialidades.join('\n'))}</textarea></label>
      <label class="campo"><span>Blocos (${cfg.blocos.length})</span><textarea id="c-blocos">${esc(cfg.blocos.join('\n'))}</textarea></label>
      <label class="campo"><span>Hospitais (${cfg.hospitais.length})</span><textarea id="c-hosps" style="min-height:70px">${esc(cfg.hospitais.join('\n'))}</textarea></label>
    </div>

    <div class="cartao">
      <h2>Armazenamento</h2>
      <p class="suave" style="margin-top:0">${qtd} parecer(es) salvos. ${uso}</p>
      <label class="campo"><span>Apagar pareceres antigos automaticamente</span>
        <select id="c-limpa"><option value="0">Nunca</option><option value="30">Mais de 30 dias</option><option value="60">Mais de 60 dias</option><option value="90">Mais de 90 dias</option></select></label>
    </div>
    <button class="btn cheio" id="salvar-cfg">Salvar ajustes</button>

    <div class="cartao" style="margin-top:12px">
      <h2>Atualização</h2>
      <p class="suave" style="margin-top:0">Versão instalada: <b>${VERSAO}</b>${ehApp() ? '' : ' (site)'}</p>
      <button class="btn sec cheio" id="ver-att">🔄 Verificar atualização</button>
      <div id="res-att" class="suave pequeno" style="margin-top:8px"></div>
      ${ehApp() ? '' : `<p class="pequeno"><a href="${LINK_APK}">Baixar o app Android (.apk)</a></p>`}
    </div>
    <p class="suave pequeno" style="text-align:center;margin-top:16px">CAMED Scan · ${ehApp() ? 'cópias em PDF ficam em Documentos/CAMED Scan.' : 'os pareceres ficam só neste celular.'}</p>`;
  $('#ver-att').onclick = async () => {
    const r = $('#res-att');
    r.innerHTML = '<span class="carregando"></span> Verificando…';
    if (!ehApp()) {
      try { const ks = await caches.keys(); await Promise.all(ks.map(k => caches.delete(k))); } catch {}
      r.textContent = 'Recarregando a versão mais nova…';
      setTimeout(() => location.reload(), 600);
      return;
    }
    try {
      const info = await checarAtualizacao(true);
      ultimaBusca = info;
      if (info.tem) {
        r.innerHTML = `Nova versão <b>${esc(info.versao)}</b> disponível. <button class="btn verde cheio" style="margin-top:8px" id="baixar-att2">⬇️ Baixar e instalar</button>`;
        $('#baixar-att2').onclick = () => instalarAtualizacao(info);
      } else r.textContent = '✓ Você já está na versão mais recente.';
    } catch (e) { r.textContent = '✗ ' + e.message; }
  };

  $('#c-modo').value = cfg.modoLeitura;
  $('#c-modelo').value = cfg.modeloPlanilha;
  $('#c-env').value = cfg.formatoEnvio;
  $('#c-cam').value = cfg.camera || 'sistema';
  $('#c-limpa').value = String(cfg.limpezaDias);
  const mostrarGemini = () => { $('#bloco-gemini').hidden = $('#c-modo').value !== 'gemini'; };
  $('#c-modo').onchange = mostrarGemini; mostrarGemini();

  $('#testar').onclick = async () => {
    const r = $('#teste-res');
    r.innerHTML = '<span class="carregando"></span>';
    try {
      const m = await escolherModelo($('#c-chave').value.trim());
      cfg.chave = $('#c-chave').value.trim(); cfg.modelo = m; salvarCfg();
      r.textContent = '✓ Funcionando (' + m + ')';
    } catch (e) { r.textContent = '✗ ' + e.message; }
  };

  $('#salvar-cfg').onclick = async () => {
    const chaveNova = $('#c-chave').value.trim();
    if (chaveNova !== cfg.chave) cfg.modelo = '';
    Object.assign(cfg, {
      modeloPlanilha: $('#c-modelo').value,
      colaborador: $('#c-colab').value.trim().toUpperCase(),
      ciente: $('#c-ciente').value.trim().toUpperCase(),
      hospital: $('#c-hosp').value.trim().toUpperCase(),
      tipo: $('#c-tipo').value.trim().toUpperCase() || 'PARECER',
      modoLeitura: $('#c-modo').value,
      chave: chaveNova,
      soTopo: $('#c-topo').checked,
      formatoEnvio: $('#c-env').value,
      camera: $('#c-cam').value,
      limpezaDias: +$('#c-limpa').value,
      especialidades: textoParaLista($('#c-esp').value),
      blocos: textoParaLista($('#c-blocos').value),
      hospitais: textoParaLista($('#c-hosps').value),
    });
    salvarCfg();
    aviso('Ajustes salvos');
    await limpezaAutomatica();
    telaConfig();
  };
}

async function limpezaAutomatica() {
  if (!cfg.limpezaDias) return;
  const n = await db.contarAntigos(cfg.limpezaDias);
  if (n && confirm(`Apagar ${n} parecer(es) com mais de ${cfg.limpezaDias} dias para liberar espaço?`)) {
    const limite = Date.now() - cfg.limpezaDias * 86400000;
    for (const p of (await db.listar()).filter(x => x.criadoEm < limite)) await apagarDoCelular(p.arquivo);
    await db.limparAntigos(cfg.limpezaDias);
    aviso(`${n} parecer(es) antigos apagados`);
  }
}

// ================= Início =================
if ('serviceWorker' in navigator && location.protocol === 'https:' && !ehApp()) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
navigator.storage?.persist?.();
irAba('escanear');
setTimeout(limpezaAutomatica, 1500);

// para testes
window.__app = { get fluxo() { return fluxo; }, get lote() { return lote; }, cfg, scan, db, aplicarLeitura, linhaPlanilha };
