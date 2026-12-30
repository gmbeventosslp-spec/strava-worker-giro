const { chromium } = require('playwright');
const fs = require('fs');

// ================== CONFIGURAÇÕES ==================
const APPS_SCRIPT_URL = 'https://script.google.com/macros/s/AKfycbxH9TMzrwoYVDjzn2-HtLzw8KUSjutlnxeRecEOOuvryLIzHKZHO4EW9Nz1Oqh8SKHluA/exec';
const ADMIN_TOKEN = 'GIRO2026_ADMIN';
const URL_PAGINA_ATLETA = 'https://legendary-kelpie-27532d.netlify.app';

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

    // Aguarda redirecionamento do link curto strava.app.link
    if (link.includes('strava.app.link')) {
      await page.waitForURL(/strava\.com\/activities\/\d+/, { timeout: 15000 }).catch(() => {});
    }

    // Trava de segurança: para tudo se pedir login ou captcha
    const urlAtual = page.url();
    const titulo = await page.title();
    if (urlAtual.includes('/login') || /just a moment|captcha|verify/i.test(titulo)) {
      return { erro: 'Strava pediu login ou captcha.', pararTudo: true };
    }

    await sleepRandom(2500, 4500);

    // Captura o ID do atleta através da página da atividade
    const athleteHref = await page.locator('a[href^="/athletes/"]').first().getAttribute('href').catch(() => null);
    if (!athleteHref) {
      return { erro: 'Atividade privada ou inacessível.', pararTudo: false };
    }

    const idMatch = athleteHref.match(/\/athletes\/(\d+)/);
    const idAtleta = idMatch ? idMatch[1] : null;
    if (!idAtleta) {
      return { erro: 'ID do atleta não encontrado na atividade.', pararTudo: false };
    }

    // Acessa o perfil do atleta
    console.log(`   ↳ Abrindo perfil do atleta ID: ${idAtleta}`);
    await page.goto(`https://www.strava.com/athletes/${idAtleta}`, { waitUntil: 'domcontentloaded', timeout: 30000 });

    // Aguarda explicitamente a tabela lateral de comparação carregar
    await page.waitForSelector('.section.comparison', { timeout: 15000 }).catch(() => {});
    await sleepRandom(3000, 5000);

    const dados = await page.evaluate((id) => {
      function identificarNomeEsporte(textoOuClasse) {
        const t = String(textoOuClasse || '').toLowerCase();
        if (/pedal|ride|bike|cicl|mtb|gravel/i.test(t)) return 'Pedalada';
        if (/corrid|run|trail/i.test(t)) return 'Corrida';
        if (/caminh|walk|hike|trilha/i.test(t)) return 'Caminhada';
        if (/nataç|natac|swim/i.test(t)) return 'Natação';
        return null;
      }

      const MAPA_FALLBACK = {
        '0': 'Corrida',
        '1': 'Pedalada',
        '2': 'Natação',
        '3': 'Caminhada'
      };

      const modalidades = [];
      const abas = Array.from(document.querySelectorAll('.section.comparison .tabs li, .section.comparison [role="tab"]'));
      const blocos = Array.from(document.querySelectorAll('.section.comparison [class*="sport-"]'));

      blocos.forEach((bloco, index) => {
        const table = bloco.querySelector('table');
        if (!table) return;

        const m = bloco.className.match(/sport-(\d+)/);
        const sId = m ? m[1] : String(index);

        // Descobre o nome real do esporte pelos textos/atributos/aba
        let nomeEsporte =
          identificarNomeEsporte(bloco.querySelector('h2, h3, h4, caption, .sport-name')?.innerText) ||
          identificarNomeEsporte(table.querySelector('caption, thead')?.innerText) ||
          identificarNomeEsporte(bloco.getAttribute('aria-label') || bloco.getAttribute('title')) ||
          (abas[index]
            ? identificarNomeEsporte(
                abas[index].innerText ||
                abas[index].getAttribute('title') ||
                abas[index].querySelector('[title]')?.getAttribute('title')
              )
            : null);

        if (!nomeEsporte) {
          nomeEsporte = MAPA_FALLBACK[sId] || `Modalidade ${sId}`;
        }

        // Lê especificamente o tbody do ano atual (ytd)
        const ytdBody =
          table.querySelector(`tbody#sport-${sId}-ytd`) ||
          table.querySelector('tbody[id$="-ytd"]');

        if (!ytdBody) return;

        const dadosAno = {};
        ytdBody.querySelectorAll('tr').forEach(tr => {
          const tds = tr.querySelectorAll('td');
          // tds[0] = rótulo | tds[1] = valor do atleta | tds[2] = comparação (ignorado)
          if (tds.length >= 2) {
            const chave = tds[0].innerText.trim();
            const valor = tds[1].innerText.replace(/\s+/g, ' ').trim();
            dadosAno[chave] = valor;
          }
        });

        const qtdAtiv = dadosAno['Atividades'] || dadosAno['Activities'] || '0';
        const ativNum = parseInt(String(qtdAtiv).replace(/\D/g, ''), 10) || 0;

        if (ativNum > 0 && !modalidades.some(x => x.id === sId)) {
          modalidades.push({
            id: sId,
            nome: nomeEsporte,
            atividades: qtdAtiv,
            distancia: dadosAno['Distância'] || dadosAno['Distance'] || '0 km',
            elevacao: dadosAno['Elevação'] || dadosAno['Elevation'] || '0 m',
            tempo: (dadosAno['Tempo'] || dadosAno['Time'] || '0h 00m').replace('min', 'm')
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
  console.log('🚀 Iniciando navegador com seu perfil do Strava...');
  const context = await chromium.launchPersistentContext('./perfil-chrome-strava', {
    headless: false,
    channel: 'chrome',
    viewport: { width: 1280, height: 800 }
  });

  // Carrega os cookies da sua sessão já logada no Chrome normal
  if (fs.existsSync('./cookies_strava.json')) {
    const cookies = JSON.parse(fs.readFileSync('./cookies_strava.json', 'utf-8'));
    const cookiesPlaywright = cookies.map(c => ({
      name: c.name,
      value: c.value,
      domain: c.domain || '.strava.com',
      path: c.path || '/',
      secure: c.secure !== false,
      httpOnly: c.httpOnly === true,
      sameSite: c.sameSite === 'no_restriction' ? 'None' : c.sameSite === 'lax' ? 'Lax' : c.sameSite === 'strict' ? 'Strict' : 'Lax'
    }));
    await context.addCookies(cookiesPlaywright);
    console.log('🍪 Cookies do Strava carregados com sucesso!');
  } else {
    console.warn('⚠️ Arquivo cookies_strava.json não encontrado na pasta.');
  }

  // Envia heartbeat imediatamente e depois a cada 60 segundos
  await enviarHeartbeat();
  const hbTimer = setInterval(enviarHeartbeat, 60 * 1000);

  console.log('✅ PC marcado como ONLINE na planilha.');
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
          await context.close();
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

        // Pausas aleatórias de segurança entre atletas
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
