const { chromium } = require('playwright');
const fs = require('fs');
const express = require('express');
const path = require('path');

// ================== CONFIGURAÇÕES (podem ser sobrescritas por variáveis de ambiente) ==================
const APPS_SCRIPT_URL = process.env.APPS_SCRIPT_URL || 'https://script.google.com/macros/s/AKfycbxH9TMzrwoYVDjzn2-HtLzw8KUSjutlnxeRecEOOuvryLIzHKZHO4EW9Nz1Oqh8SKHluA/exec';
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || 'GIRO2026_ADMIN';
const URL_PAGINA_ATLETA = process.env.URL_PAGINA_ATLETA || 'https://meuano2026.gmbd.com.br';

// Intervalo entre verificações da fila quando não há pedidos (em ms)
const INTERVALO_CHECK_MS = 20 * 1000;

// ================== UTILITÁRIOS ==================
const sleep = (ms) => new Promise(res => setTimeout(res, ms));
const sleepRandom = (min, max) => {
  const ms = Math.floor(Math.random() * (max - min + 1)) + min;
  return sleep(ms);
};

async function enviarHeartbeat() {
  try {
    await fetch(APPS_SCRIPT_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'heartbeat', token: ADMIN_TOKEN })
    });
  } catch (err) {
    console.warn('⚠️ Falha ao enviar heartbeat:', err.message);
  }
}

async function listarPendentes() {
  const url = `${APPS_SCRIPT_URL}?action=list_pending&token=${encodeURIComponent(ADMIN_TOKEN)}`;
  const resp = await fetch(url);
  const data = await resp.json();
  if (!data.ok) throw new Error(data.erro || 'Erro ao listar pendentes.');
  return data.pendentes || [];
}

async function atualizarPedido(linha, status, dados, observacao) {
  const payload = { action: 'update_order', token: ADMIN_TOKEN, linha, status };
  if (dados !== undefined) payload.dados = dados;
  if (observacao !== undefined) payload.observacao = observacao;

  await fetch(APPS_SCRIPT_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
}

function gerarLinkWhatsApp(telefone, nome) {
  let num = String(telefone || '').replace(/\D/g, '');
  if (!num) return null;
  if (num.length <= 11 && !num.startsWith('55')) num = '55' + num;

  const msg = encodeURIComponent(
    `Olá, ${nome}! 🎉 Seu flyer "Meu Ano em Movimento 2026" do Desafio Giro já está pronto!\n` +
    `Acesse o link, digite seu CPF e baixe em alta resolução:\n${URL_PAGINA_ATLETA}`
  );
  return `https://wa.me/${num}?text=${msg}`;
}

function carregarCookiesStrava() {
  let raw = null;
  if (process.env.STRAVA_COOKIES_JSON && process.env.STRAVA_COOKIES_JSON.trim()) {
    raw = process.env.STRAVA_COOKIES_JSON.trim();
  } else if (fs.existsSync('./cookies_strava.json')) {
    raw = fs.readFileSync('./cookies_strava.json', 'utf-8');
  }

  if (!raw) return null;

  const cookies = JSON.parse(raw);
  return cookies.map(c => ({
    name: c.name,
    value: c.value,
    domain: c.domain || '.strava.com',
    path: c.path || '/',
    secure: c.secure !== false,
    httpOnly: c.httpOnly === true,
    sameSite:
      c.sameSite === 'no_restriction' ? 'None'
      : c.sameSite === 'lax' ? 'Lax'
      : c.sameSite === 'strict' ? 'Strict'
      : 'Lax'
  }));
}

// ================== COLETA NO STRAVA ==================
async function coletarAtleta(context, linkRaw) {
  const match = String(linkRaw || '').match(/https?:\/\/[^\s]+/);
  if (!match) {
    return { erro: 'Link da atividade inválido.', pararTudo: false };
  }
  const link = match[0].trim();

  const page = await context.newPage();
  try {
    await page.goto(link, { waitUntil: 'domcontentloaded', timeout: 30000 });

    if (link.includes('strava.app.link')) {
      await page.waitForURL(/strava\.com\/activities\/\d+/, { timeout: 15000 }).catch(() => {});
    }

    const urlAtual = page.url();
    const titulo = await page.title();
    if (urlAtual.includes('/login') || /just a moment|captcha|verify/i.test(titulo)) {
      return { erro: 'Strava pediu login ou captcha. Atualize a variável STRAVA_COOKIES_JSON.', pararTudo: true };
    }

    await sleepRandom(2500, 4500);

    const athleteHref = await page.evaluate(() => {
      // Busca o link do atleta DENTRO da área principal da atividade (evita o menu do topo)
      const seletores = [
        'main a[href*="/athletes/"]',
        '.heading a[href*="/athletes/"]',
        '.details-container a[href*="/athletes/"]',
        '.title a[href*="/athletes/"]',
        '[data-testid="activity-heading"] a[href*="/athletes/"]'
      ];
      for (const sel of seletores) {
        const el = document.querySelector(sel);
        if (el && el.getAttribute('href')) return el.getAttribute('href');
      }
      return null;
    });

    if (!athleteHref) {
      return { erro: 'Atividade privada ou inacessível.', pararTudo: false };
    }

    const idMatch = athleteHref.match(/\/athletes\/(\d+)/);
    const idAtleta = idMatch ? idMatch[1] : null;
    if (!idAtleta) {
      return { erro: 'ID do atleta não encontrado na atividade.', pararTudo: false };
    }

    console.log(`   ↳ Abrindo perfil do atleta ID: ${idAtleta}`);
    await page.goto(`https://www.strava.com/athletes/${idAtleta}`, { waitUntil: 'domcontentloaded', timeout: 30000 });

    await page.waitForSelector('.section.comparison', { timeout: 15000 }).catch(() => {});
    await sleepRandom(3000, 5000);

    const dados = await page.evaluate((id) => {
      const MAPA_ESPORTES = {
        '0': 'Corrida',
        '1': 'Pedalada',
        '2': 'Natação',
        '3': 'Caminhada'
      };

      function classificarPorTexto(texto) {
        const t = String(texto || '').toLowerCase();
        if (/pedalada|ciclismo|bike|ride|cycling|mtb|gravel/i.test(t)) return 'Pedalada';
        if (/corrida|correr|run\b|running|trail/i.test(t)) return 'Corrida';
        if (/caminhada|caminhar|walk\b|trilha|hike|hiking/i.test(t)) return 'Caminhada';
        if (/nata[çc]|swim/i.test(t)) return 'Natação';
        return null;
      }

      function detectarNomeEsporte(bloco, sId, distStr, tempoStr) {
        // 1) Procura o rótulo APENAS dentro do próprio bloco da modalidade
        const textoInterno = [
          bloco.getAttribute('title'),
          bloco.getAttribute('aria-label'),
          bloco.querySelector('h2, h3, h4, .title, .sport-name, caption, thead th')?.innerText,
          bloco.querySelector('use')?.getAttribute('xlink:href'),
          bloco.querySelector('use')?.getAttribute('href'),
          bloco.querySelector('img')?.getAttribute('alt')
        ].filter(Boolean).join(' ');

        const achouInterno = classificarPorTexto(textoInterno);
        if (achouInterno) return achouInterno;

        // 2) Se não achou dentro do bloco, procura a aba ESPECÍFICA daquele sId
        const aba = document.querySelector(
          `[data-sport="${sId}"], [href="#sport-${sId}"], li.sport-${sId}`
        );
        if (aba) {
          const textoAba = [
            aba.getAttribute('title'),
            aba.getAttribute('aria-label'),
            aba.querySelector('img')?.getAttribute('alt'),
            aba.querySelector('[title]')?.getAttribute('title'),
            aba.querySelector('use')?.getAttribute('xlink:href'),
            aba.querySelector('use')?.getAttribute('href'),
            aba.innerText
          ].filter(Boolean).join(' ');

          const achouAba = classificarPorTexto(textoAba);
          if (achouAba) return achouAba;
        }

        // 3) Fallback individual pela velocidade média (km/h)
        const distNum = parseFloat(String(distStr || '').replace(/\./g, '').replace(',', '.')) || 0;
        const hMatch = String(tempoStr || '').match(/(\d+)\s*h/i);
        const mMatch = String(tempoStr || '').match(/(\d+)\s*m/i);
        const horas = (hMatch ? parseInt(hMatch[1], 10) : 0) + (mMatch ? parseInt(mMatch[1], 10) / 60 : 0);
        if (distNum > 0 && horas > 0) {
          const vel = distNum / horas;
          if (vel >= 15) return 'Pedalada';
          if (vel >= 7.5) return 'Corrida';
          return 'Caminhada';
        }

        return MAPA_ESPORTES[sId] || `Modalidade ${sId}`;
      }

      const modalidades = [];
      const blocos = Array.from(document.querySelectorAll('.section.comparison [class*="sport-"]'));

      blocos.forEach((bloco, index) => {
        const table = bloco.querySelector('table');
        if (!table) return;

        const m = bloco.className.match(/sport-(\d+)/);
        const sId = m ? m[1] : String(index);

        if (modalidades.some(x => x.id === sId)) return;

        const ytdBody =
          table.querySelector(`tbody#sport-${sId}-ytd`) ||
          table.querySelector('tbody[id$="-ytd"]');

        if (!ytdBody) return;

        const dadosAno = {};
        ytdBody.querySelectorAll('tr').forEach(tr => {
          const tds = tr.querySelectorAll('td');
          if (tds.length >= 2) {
            const chave = tds[0].innerText.trim();
            const valor = tds[1].innerText.replace(/\s+/g, ' ').trim();
            dadosAno[chave] = valor;
          }
        });

        const qtdAtiv = dadosAno['Atividades'] || dadosAno['Activities'] || '0';
        const ativNum = parseInt(String(qtdAtiv).replace(/\D/g, ''), 10) || 0;

        if (ativNum > 0) {
          const distStr = dadosAno['Distância'] || dadosAno['Distance'] || '0 km';
          const tempoStr = (dadosAno['Tempo'] || dadosAno['Time'] || '0h 00m').replace('min', 'm');

          modalidades.push({
            id: sId,
            nome: detectarNomeEsporte(bloco, sId, distStr, tempoStr),
            atividades: qtdAtiv,
            distancia: distStr,
            elevacao:
              Object.entries(dadosAno).find(([k]) => /elev/i.test(k))?.[1] ||
              dadosAno['Elevação'] ||
              dadosAno['Elevation'] ||
              '0 m',
            tempo: tempoStr
          });
        }
      });

      return { id, ano: 2026, modalidades };
    }, idAtleta);

    if (!dados.modalidades.length) {
      return { erro: 'Nenhuma modalidade com dados públicos de 2026 encontrada.', pararTudo: false };
    }

    return { ok: true, dados };
  } catch (err) {
    return { erro: err.message, pararTudo: false };
  } finally {
    await page.close();
  }
}

// ================== LOOP PRINCIPAL ==================
(async () => {
  console.log('☁️ Iniciando worker Strava em modo NUVEM (headless)...');

  const browser = await chromium.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage']
  });

  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'
  });

  const cookies = carregarCookiesStrava();
  if (cookies && cookies.length > 0) {
    await context.addCookies(cookies);
    console.log('🍪 Cookies do Strava carregados com sucesso!');
  } else {
    console.warn('⚠️ Nenhum cookie encontrado em STRAVA_COOKIES_JSON ou cookies_strava.json.');
  }

  await enviarHeartbeat();
  const hbTimer = setInterval(enviarHeartbeat, 60 * 1000);

  console.log('✅ Servidor marcado como ONLINE na planilha.');
  console.log('⏳ Monitorando a fila de pedidos pendentes...\n');

  let processadosNoLote = 0;

  while (true) {
    try {
      const pendentes = await listarPendentes();

      if (pendentes.length === 0) {
        await sleep(INTERVALO_CHECK_MS);
        continue;
      }

      for (const item of pendentes) {
        console.log(`\n▶ Processando: ${item.nome} (${item.cidade}) — Linha ${item.linha}`);
        await atualizarPedido(item.linha, 'PROCESSANDO');

        const res = await coletarAtleta(context, item.linkStrava);

        if (res.pararTudo) {
          console.error(`🚨 ALERTA DE SEGURANÇA: ${res.erro}`);
          await atualizarPedido(item.linha, 'PENDENTE', undefined, res.erro);
          clearInterval(hbTimer);
          await browser.close();
          process.exit(1);
        }

        if (res.erro) {
          console.warn(`⚠️ ERRO (${item.nome}): ${res.erro}`);
          await atualizarPedido(item.linha, 'ERRO', undefined, res.erro);
        } else {
          await atualizarPedido(item.linha, 'PRONTO', res.dados, 'Coletado com sucesso.');
          processadosNoLote++;
          console.log(`✅ PRONTO: ${item.nome} (${res.dados.modalidades.length} modalidade(s))`);
          res.dados.modalidades.forEach(m => {
            console.log(`   • ${m.nome}: ${m.atividades} ativ. | ${m.distancia} | ${m.elevacao} | ${m.tempo}`);
          });

          const wa = gerarLinkWhatsApp(item.telefone, item.nome);
          if (wa) console.log(`📲 Avisar no WhatsApp: ${wa}`);
        }

        if (processadosNoLote > 0 && processadosNoLote % 10 === 0) {
          console.log('⏳ Pausa maior de 2 minutos (proteção de lote)...');
          await sleepRandom(120000, 150000);
        } else {
          await sleepRandom(12000, 22000);
        }
      }
    } catch (err) {
      console.error('❌ Erro no loop:', err.message);
      await sleep(INTERVALO_CHECK_MS);
    }
  }
})();

// ================== SERVIDOR WEB (SITE DO ATLETA) ==================
const app = express();
const PORT = process.env.PORT || 3000;

// Serve os arquivos da pasta public (index.html, style.css, app.js, cabecalho.png, rodape.png)
app.use(express.static(path.join(__dirname, 'public')));

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// Proxy simples para evitar erro de CORS ao carregar a foto do Google Drive no flyer
app.get('/foto-proxy', async (req, res) => {
  try {
    const fileId = req.query.id;
    if (!fileId) return res.status(400).send('ID não informado');
    const url = `https://drive.google.com/uc?export=view&id=${encodeURIComponent(fileId)}`;
    const resp = await fetch(url);
    if (!resp.ok) return res.status(502).send('Erro ao buscar imagem');
    const contentType = resp.headers.get('content-type') || 'image/jpeg';
    res.setHeader('Content-Type', contentType);
    res.setHeader('Access-Control-Allow-Origin', '*');
    const buffer = Buffer.from(await resp.arrayBuffer());
    res.send(buffer);
  } catch (err) {
    res.status(500).send('Erro no proxy de imagem');
  }
});

app.listen(PORT, () => {
  console.log(`🌐 Site do atleta disponível na porta ${PORT}`);
});
