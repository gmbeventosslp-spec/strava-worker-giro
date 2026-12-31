const APPS_SCRIPT_URL = 'https://script.google.com/macros/s/AKfycbxH9TMzrwoYVDjzn2-HtLzw8KUSjutlnxeRecEOOuvryLIzHKZHO4EW9Nz1Oqh8SKHluA/exec';

let atletaAtual = { cpf: '', nome: '', nomeCurto: '', cidade: '', dados: null, fotoUrl: '' };
let modIdx = 0;
let layoutModo = 'base';
let pollingTimer = null;
let posX = 0, posY = 0, scale = 1, dragging = false, startX = 0, startY = 0;

function formatarNomeExibicao(nomeCompleto, nomeAvatar) {
  const avatar = String(nomeAvatar || '').trim();
  if (avatar) return avatar;
  return String(nomeCompleto || 'ATLETA').trim().split(/\s+/).slice(0, 2).join(' ');
}

document.getElementById('inCpf').addEventListener('input', (e) => {
  let v = e.target.value.replace(/\D/g, '').slice(0, 11);
  v = v.replace(/(\d{3})(\d)/, '$1.$2');
  v = v.replace(/(\d{3})(\d)/, '$1.$2');
  v = v.replace(/(\d{3})(\d{1,2})$/, '$1-$2');
  e.target.value = v;
});

function mostrarTela(id) {
  ['stepCpf', 'stepEnvio', 'stepStatus', 'stepFlyer'].forEach(t => {
    document.getElementById(t).classList.toggle('hidden', t !== id);
  });
}

function sairTrocarUsuario() {
  if (pollingTimer) { clearInterval(pollingTimer); pollingTimer = null; }
  atletaAtual = { cpf: '', nome: '', nomeCurto: '', cidade: '', dados: null, fotoUrl: '' };
  modIdx = 0;
  layoutModo = 'base';
  document.getElementById('inCpf').value = '';
  document.getElementById('inLink').value = '';
  document.getElementById('inFoto').value = '';
  document.getElementById('inTrocarFoto').value = '';
  document.getElementById('errCpf').textContent = '';
  document.getElementById('errEnvio').textContent = '';
  document.getElementById('fFoto').src = '';
  posX = 0; posY = 0; scale = 1;
  document.getElementById('zoomRange').value = 1;
  aplicarTransform();
  mostrarTela('stepCpf');
}

async function validarCpf() {
  const cpf = document.getElementById('inCpf').value.replace(/\D/g, '');
  const err = document.getElementById('errCpf');
  err.textContent = '';
  if (cpf.length !== 11) { err.textContent = 'Digite os 11 números do CPF.'; return; }

  const btn = document.getElementById('btnValidar');
  btn.disabled = true; btn.textContent = 'Verificando...';

  try {
    const resp = await fetch(APPS_SCRIPT_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ action: 'validate_cpf', cpf })
    });
    const data = await resp.json();
    if (!data.ok) { err.textContent = data.erro || 'CPF não encontrado.'; return; }

    const nomeCurto = formatarNomeExibicao(data.nome, data.nomeCurto || data.nomeAvatar);
    atletaAtual = {
      cpf,
      nome: data.nome,
      nomeCurto,
      cidade: data.cidade,
      dados: data.pedido?.dados || null,
      fotoUrl: data.pedido?.fotoUrl || ''
    };

    if (data.pedido && data.pedido.status === 'PRONTO' && data.pedido.dados) {
      abrirTelaFlyer();
    } else if (data.pedido && (data.pedido.status === 'PENDENTE' || data.pedido.status === 'PROCESSANDO')) {
      abrirTelaStatus(data.pcOnline, data.pedido.status);
    } else {
      document.getElementById('boasVindas').innerHTML = `Olá, <strong>${nomeCurto}</strong> (${data.cidade})!`;
      mostrarTela('stepEnvio');
    }
  } catch (e) {
    err.textContent = 'Erro ao conectar. Tente novamente.';
  } finally {
    btn.disabled = false; btn.textContent = 'Acessar';
  }
}

async function enviarPedido() {
  const linkStrava = document.getElementById('inLink').value.trim();
  const file = document.getElementById('inFoto').files[0];
  const err = document.getElementById('errEnvio');
  err.textContent = '';
  if (!linkStrava) { err.textContent = 'Cole o link da sua atividade do Strava.'; return; }

  const btn = document.getElementById('btnEnviarPedido');
  btn.disabled = true; btn.textContent = 'Enviando...';

  let fotoBase64 = '', fotoMime = '';
  if (file) {
    const dataUrl = await new Promise(res => {
      const r = new FileReader();
      r.onload = () => res(r.result);
      r.readAsDataURL(file);
    });
    const parts = dataUrl.split(',');
    fotoMime = file.type || 'image/jpeg';
    fotoBase64 = parts[1] || '';
  }

  try {
    const resp = await fetch(APPS_SCRIPT_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ action: 'submit_order', cpf: atletaAtual.cpf, linkStrava, fotoBase64, fotoMime })
    });
    const data = await resp.json();
    if (!data.ok) { err.textContent = data.erro || 'Erro ao enviar.'; return; }
    atletaAtual.fotoUrl = data.fotoUrl || '';
    abrirTelaStatus(data.pcOnline, 'PENDENTE');
  } catch (e) {
    err.textContent = 'Erro ao enviar pedido.';
  } finally {
    btn.disabled = false; btn.textContent = 'Gerar Meu Flyer';
  }
}

function mostrarOverlay(ativo, titulo, subtitulo) {
  const ov = document.getElementById('loadingOverlay');
  if (!ov) return;
  if (titulo) ov.querySelector('.loading-title').textContent = titulo;
  if (subtitulo) ov.querySelector('.loading-sub').innerHTML = subtitulo;
  ov.classList.toggle('hidden', !ativo);
}

function sairTrocarUsuario() {
  if (pollingTimer) { clearInterval(pollingTimer); pollingTimer = null; }
  mostrarOverlay(false);
  atletaAtual = { cpf: '', nome: '', nomeCurto: '', cidade: '', dados: null, fotoUrl: '' };
  modIdx = 0;
  layoutModo = 'base';
  document.getElementById('inCpf').value = '';
  document.getElementById('inLink').value = '';
  document.getElementById('inFoto').value = '';
  document.getElementById('inTrocarFoto').value = '';
  document.getElementById('errCpf').textContent = '';
  document.getElementById('errEnvio').textContent = '';
  document.getElementById('fFoto').src = '';
  posX = 0; posY = 0; scale = 1;
  document.getElementById('zoomRange').value = 1;
  aplicarTransform();
  mostrarTela('stepCpf');
}

function abrirTelaStatus(pcOnline, status) {
  mostrarTela('stepStatus');
  const box = document.getElementById('msgStatus');

  if (pcOnline) {
    box.innerHTML = `⏳ <strong>Processando seu flyer...</strong><br>Aguarde alguns segundos, estamos buscando seus dados de 2026 no Strava.`;
    mostrarOverlay(
      true,
      'Gerando seu flyer...',
      'Estamos buscando seus dados de 2026 no Strava.<br>Por favor, aguarde sem fechar esta página.'
    );
  } else {
    box.innerHTML = `🕒 <strong>Pedido na fila (${status})</strong><br>Assim que estiver pronto, você será avisado no WhatsApp.`;
    mostrarOverlay(false);
  }

  if (pollingTimer) clearInterval(pollingTimer);
  pollingTimer = setInterval(atualizarStatus, 8000);
}

async function atualizarStatus() {
  if (!atletaAtual.cpf) return;
  try {
    const resp = await fetch(`${APPS_SCRIPT_URL}?action=check_status&cpf=${encodeURIComponent(atletaAtual.cpf)}`);
    const data = await resp.json();
    if (data.ok && data.status === 'PRONTO' && data.dados) {
      clearInterval(pollingTimer); pollingTimer = null;
      mostrarOverlay(false);
      atletaAtual.dados = data.dados;
      atletaAtual.fotoUrl = data.fotoUrl || atletaAtual.fotoUrl;
      abrirTelaFlyer();
    } else if (data.ok && data.status === 'ERRO') {
      clearInterval(pollingTimer); pollingTimer = null;
      mostrarOverlay(false);
      document.getElementById('msgStatus').innerHTML = `⚠️ <strong>Erro:</strong> ${data.observacao || 'Não foi possível ler seu perfil.'}`;
    } else if (data.ok && data.pcOnline === false) {
      mostrarOverlay(false);
    }
  } catch (e) {}
}

function extrairIdDrive(url) {
  const m = String(url || '').match(/[?&]id=([^&]+)/);
  return m ? m[1] : null;
}

function abrirTelaFlyer() {
  mostrarTela('stepFlyer');
  document.getElementById('fNome').textContent = atletaAtual.nomeCurto || formatarNomeExibicao(atletaAtual.nome);
  document.getElementById('fCidade').textContent = atletaAtual.cidade;

  const fFoto = document.getElementById('fFoto');
  fFoto.onload = () => preencherTela();
  const driveId = extrairIdDrive(atletaAtual.fotoUrl);
  fFoto.src = driveId ? `/foto-proxy?id=${encodeURIComponent(driveId)}` : atletaAtual.fotoUrl;

  modIdx = 0;
  renderFlyerStats();
  atualizarBotoesLayout();
}

function alternarModalidade() {
  const mods = atletaAtual.dados?.modalidades || [];
  if (mods.length <= 1) return;
  modIdx = (modIdx + 1) % mods.length;
  renderFlyerStats();
}

function renderFlyerStats() {
  const mods = atletaAtual.dados?.modalidades || [];
  const m = mods[modIdx];
  if (!m) return;

  const btnMod = document.getElementById('btnToggleMod');
  document.getElementById('txtModAtual').textContent = m.nome;
  btnMod.disabled = mods.length <= 1;
  btnMod.style.opacity = mods.length <= 1 ? '0.65' : '1';

  const isRun = /corrid|caminh/i.test(m.nome);
  btnMod.classList.toggle('mod-walk', isRun);
  btnMod.classList.toggle('mod-pedal', !isRun);

  document.getElementById('fModCard').classList.toggle('run', isRun);
  document.getElementById('fModNome').textContent = m.nome;
  document.getElementById('fAtiv').textContent = m.atividades || '0';
  document.getElementById('fDist').textContent = formatarDistanciaBR(m.distancia);
  document.getElementById('fTempo').textContent = m.tempo || '0h';
}

function alternarLayout() {
  layoutModo = layoutModo === 'base' ? 'right' : 'base';
  atualizarBotoesLayout();
}

function atualizarBotoesLayout() {
  document.getElementById('flyer').classList.toggle('layout-right', layoutModo === 'right');
  document.getElementById('txtLayoutAtual').textContent = layoutModo === 'base' ? 'Na Base' : 'À Direita';
}

document.getElementById('inTrocarFoto').addEventListener('change', (e) => {
  const file = e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = ev => {
    const fFoto = document.getElementById('fFoto');
    fFoto.onload = () => preencherTela();
    fFoto.src = ev.target.result;
  };
  reader.readAsDataURL(file);
});

function preencherTela() {
  const fFoto = document.getElementById('fFoto');
  const layer = document.getElementById('photoLayer');
  if (!fFoto.naturalWidth || !fFoto.naturalHeight) return;

  const lw = layer.clientWidth || 430;
  const lh = layer.clientHeight || 537.5;
  const imgRatio = fFoto.naturalWidth / fFoto.naturalHeight;
  const boxRatio = lw / lh;

  if (imgRatio > boxRatio) {
    fFoto.style.height = lh + 'px';
    fFoto.style.width = (lh * imgRatio) + 'px';
  } else {
    fFoto.style.width = lw + 'px';
    fFoto.style.height = (lw / imgRatio) + 'px';
  }
  posX = 0; posY = 0; scale = 1;
  document.getElementById('zoomRange').value = 1;
  aplicarTransform();
}

function aplicarTransform() {
  document.getElementById('fFoto').style.transform = `translate(calc(-50% + ${posX}px), calc(-50% + ${posY}px)) scale(${scale})`;
}

document.getElementById('zoomRange').addEventListener('input', (e) => { scale = parseFloat(e.target.value); aplicarTransform(); });
const layer = document.getElementById('photoLayer');
layer.addEventListener('mousedown', e => { dragging = true; startX = e.clientX - posX; startY = e.clientY - posY; });
window.addEventListener('mousemove', e => { if (!dragging) return; posX = e.clientX - startX; posY = e.clientY - startY; aplicarTransform(); });
window.addEventListener('mouseup', () => dragging = false);
layer.addEventListener('touchstart', e => { const t = e.touches[0]; dragging = true; startX = t.clientX - posX; startY = t.clientY - posY; }, { passive: true });
layer.addEventListener('touchmove', e => { if (!dragging) return; e.preventDefault(); const t = e.touches[0]; posX = t.clientX - startX; posY = t.clientY - startY; aplicarTransform(); }, { passive: false });
window.addEventListener('touchend', () => dragging = false);

function baixarFlyer() {
  const flyer = document.getElementById('flyer');
  const escalaExata = 1080 / flyer.clientWidth;
  html2canvas(flyer, { scale: escalaExata, backgroundColor: '#0d1015', useCORS: true }).then(canvas => {
    const a = document.createElement('a');
    a.download = `desafio_giro_2026_${(atletaAtual.nomeCurto || atletaAtual.nome || 'atleta').toLowerCase().replace(/[^a-z0-9]+/g, '_')}.png`;
    a.href = canvas.toDataURL('image/png');
    a.click();
  });
}
function formatarDistanciaBR(valor) {
  let s = String(valor || '0 km').trim();
  // Padrão americano: 1,003.2 km -> 1.003,2 km
  if (/,\d{3}\./.test(s)) {
    s = s.replace(/,/g, '#').replace(/\./g, ',').replace(/#/g, '.');
  } else if (/,\d{3}\b/.test(s)) {
    s = s.replace(/,/g, '.');
  } else {
    s = s.replace(/(\d)\.(\d{1,2})\b/, '$1,$2');
  }
  return s;
}
