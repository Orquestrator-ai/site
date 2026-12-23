// Lacre: lê o que cada site entrega e compara com o que foi publicado no repositório dele.
// Sem dependências. Não guarda nada: quem lembra é o serviço, que manda o roteiro de cada rodada.
import {createHash, randomUUID} from "node:crypto";

const DONO = "Orquestrator-ai";
const AGENTE = "Lacre-Orquestrator/1 (+https://orquestrator.ai)";
// Nos sites a sonda se apresenta como um navegador comum: quem servisse duas versões não deve reconhecê-la pelo nome.
const VISITANTE = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36";
const DESDE = Date.UTC(2020, 0, 1);
const INICIO = "index.html";
// O programa que avisa ao Tropeço o que falhou para quem visita. A sonda já lê a página inicial de cada site; diz também se ele está lá.
const COLETOR = "/assets/tropeco/t.js";
const SIMULTANEAS = 6; // por site, e os nove são lidos ao mesmo tempo
const SEGUNDA_LEITURA = 15000;
// Lido depressa demais, o GitHub pede calma (429). A espera cresce a cada pedido e, somada, cabe no prazo de cada site (rodar.mjs).
const CALMA = 30000, PACIENCIA = 5 * 60000;
const LISTA_MAX = 40;
const JANELA_DO_LIVRO = 90 * 86400000;
// Quantas publicações recentes ganham a contagem de arquivos, e quantas servem para reconhecer uma versão antiga no ar.
const COM_CONTAGEM = 12, VERSOES_CONHECIDAS = 3;
// Páginas e código são relidos por inteiro em menos de um dia; o resto, em menos de uma semana. O pedaço de cada rodada
// sai do tempo desde a última leitura do site, porque o GitHub atrasa: rodada que chega tarde lê mais.
const HORA = 3600000, RITMO = HORA / 2, VOLTA = {texto: 20 * HORA, midia: 140 * HORA};
const TEXTO = /\.(?:html?|m?js|css|json|webmanifest|xml|txt|svg|map)$/i;

const esperar = ms => new Promise(r => setTimeout(r, ms));
const classeDe = caminho => TEXTO.test(caminho) ? "texto" : "midia";
// O GitHub guarda .github/ e o Pages não a entrega.
const servido = caminho => !caminho.startsWith(".github/");
// A página de uma pasta é lida pelo endereço que o visitante abre, a pasta, e não por «index.html».
const endereco = caminho => caminho.replace(/(^|\/)index\.html$/, "$1").split("/").map(encodeURIComponent).join("/");
const conteudoEstranho = d => d.tipo === "mudou" && !d.versao;
const limpa = (s, n) => String(s ?? "").split("\n")[0].replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, n);

export function impressaoDoArquivo(bytes) {
  return createHash("sha1").update("blob " + bytes.length + "\0").update(bytes).digest("hex");
}

// Uma impressão só para o site inteiro. `trocas` põe no lugar do publicado o que foi lido no ar (null: não está lá).
export function impressaoDoSite(arvore, trocas = new Map()) {
  const linhas = new Map([...arvore].map(([caminho, a]) => [caminho, a.impressao]));
  for (const [caminho, impressao] of trocas) impressao ? linhas.set(caminho, impressao) : linhas.delete(caminho);
  const h = createHash("sha256");
  for (const caminho of [...linhas.keys()].sort()) h.update(caminho + "\0" + linhas.get(caminho) + "\n");
  return h.digest("hex");
}

// Próximo pedaço da volta: continua depois do marcador, mesmo que aquele arquivo já não exista. `parte` 1 é a volta inteira.
export function trecho(caminhos, depoisDe, parte) {
  const inicio = depoisDe == null || parte >= 1 ? 0 : caminhos.findIndex(c => c > depoisDe);
  const pedaco = inicio < 0 ? [] : caminhos.slice(inicio, inicio + Math.ceil(caminhos.length * parte));
  const fechou = inicio < 0 || inicio + pedaco.length >= caminhos.length;
  return {caminhos: pedaco, ate: fechou ? null : pedaco.at(-1), fechou};
}

function entre(antes, depois) {
  const novos = [], mudados = [];
  for (const [caminho, a] of depois) {
    const velho = antes.get(caminho);
    if (!velho) novos.push(caminho); else if (velho.impressao !== a.impressao) mudados.push(caminho);
  }
  return {novos, mudados, removidos: [...antes.keys()].filter(c => !depois.has(c))};
}

const caminhosDe = d => [...d.novos, ...d.mudados, ...d.removidos];

async function emParalelo(itens, acao) {
  const saida = new Map();
  let i = 0;
  await Promise.all(Array.from({length: Math.min(SIMULTANEAS, itens.length)}, async () => {
    while (i < itens.length) { const item = itens[i++]; saida.set(item, await acao(item)); }
  }));
  return saida;
}

export function criarBusca({requisitar = fetch, pausa = esperar, aoCalar = () => {}, aoEsperar = () => {}} = {}) {
  const sites = new Map();
  // Todos os que leem aquele site param juntos e voltam juntos. Devolve falso quando a paciência da rodada acabou.
  function pedirCalma(site, prazo) {
    if (site.calma) return true;
    const ms = Math.max(CALMA * (site.vezes + 1), Number(prazo) * 1000 || 0);
    if (site.gasto + ms > PACIENCIA) { site.desistiu = true; return false; }
    site.vezes++; site.gasto += ms; aoEsperar(ms);
    site.calma = pausa(ms).then(() => { site.calma = null; });
    return true;
  }
  return async function buscar(dominio, caminho, direto = false) {
    if (!sites.has(dominio)) sites.set(dominio, {calma: null, vezes: 0, gasto: 0, desistiu: false});
    const site = sites.get(dominio);
    // O parâmetro escapa da cópia guardada na rede do GitHub: mostra o que a origem entrega agora.
    const url = "https://" + dominio + "/" + endereco(caminho) + (direto ? "?v=" + randomUUID().slice(0, 8) : "");
    let falha;
    for (let n = 0; n < 3; n++) {
      if (n) await pausa(1500 * n);
      while (site.calma) await site.calma;
      if (site.desistiu) { falha = "respondeu 429"; break; }
      try {
        const r = await requisitar(url, {redirect: "manual", credentials: "omit", headers: {"user-agent": VISITANTE}, signal: AbortSignal.timeout(60000)});
        if (r.status === 200) return {http: 200, bytes: Buffer.from(await r.arrayBuffer())};
        await r.body?.cancel();
        // Só 408, 429 e 5xx são passageiros. Qualquer outra é a resposta do endereço, e não é o arquivo publicado.
        if (r.status < 500 && r.status !== 408 && r.status !== 429) return {http: r.status};
        falha = "respondeu " + r.status;
        // Quem foi mandado esperar não gastou uma tentativa.
        if (r.status === 429) { if (!pedirCalma(site, r.headers.get("retry-after"))) break; n--; }
      } catch (e) { falha = e?.name === "TimeoutError" ? "não respondeu a tempo" : "não aceitou a conexão"; }
    }
    aoCalar(falha);
    return {falha};
  };
}

export function criarApi({token, requisitar = fetch, pausa = esperar} = {}) {
  async function chamar(caminho, chave) {
    try {
      const r = await requisitar("https://api.github.com/repos/" + DONO + "/" + caminho, {
        headers: {accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": AGENTE, ...(chave ? {authorization: "Bearer " + chave} : {})},
        signal: AbortSignal.timeout(30000)});
      if (r.ok) return {status: r.status, dados: await r.json()};
      await r.body?.cancel();
      return {status: r.status};
    } catch { return {status: 0}; }
  }
  return async function api(caminho) {
    for (let n = 0;; n++) {
      let r = await chamar(caminho, token);
      // A credencial da execução é do repositório dela; a leitura pública dos outros não precisa de nenhuma.
      if (token && [401, 403, 404].includes(r.status)) r = await chamar(caminho);
      if (r.dados) return r.dados;
      if (n || (r.status && r.status < 500)) throw Object.assign(new Error(r.status ? "O GitHub respondeu " + r.status + "." : "O GitHub não respondeu."), {status: r.status});
      await pausa(2000);
    }
  };
}

async function publicacoesNovas({site, registro, commits, arvore, foiAoAr, api, agora}) {
  const conhecida = registro.findIndex(p => String(p.id) === site.publicacao), novas = [];
  for (const p of conhecida < 0 ? registro : registro.slice(0, conhecida)) {
    // Na primeira vez, a publicação mais recente entra mesmo que seja antiga: o painel precisa dizer qual é.
    if (Date.parse(p.created_at) <= agora - JANELA_DO_LIVRO && (conhecida >= 0 || novas.length)) break;
    // Se o GitHub não disser o que foi feito de uma, as mais novas do que ela esperam a próxima rodada: entrando já, ela nunca mais seria vista.
    try { if (await foiAoAr(p)) novas.push(p); } catch { novas.length = 0; }
  }
  const saida = [];
  for (const [i, p] of novas.entries()) {
    const posicao = commits.findIndex(c => c.sha === p.sha), anterior = novas[i + 1] ?? registro[conhecida];
    const fim = anterior ? commits.findIndex(c => c.sha === anterior.sha) : -1;
    const dados = commits[posicao] ?? await api(site.repositorio + "/commits/" + p.sha).catch(() => null);
    let arquivos = null;
    if (anterior && i < COM_CONTAGEM) {
      // A contagem é um detalhe do livro: se o GitHub não entregar a árvore antiga, a publicação entra sem ela.
      try { const d = entre(await arvore(anterior.sha), await arvore(p.sha)); arquivos = {novos: d.novos.length, mudados: d.mudados.length, removidos: d.removidos.length}; } catch {}
    }
    saida.push({id: String(p.id), commit: p.sha, em: Date.parse(p.created_at), autor: limpa(dados?.commit.author?.name, 60) || null,
      conta: limpa(p.creator?.login, 60) || null, titulo: limpa(dados?.commit.message, 140), commits: posicao >= 0 && fim > posicao ? fim - posicao : null, arquivos});
  }
  return saida;
}

// Lê um site. Nunca lança: site ou GitHub que não respondeu é «sem_resposta», que não é bom nem ruim.
export async function conferirSite(site, {api, buscar, pausa = esperar, agora = Date.now}) {
  const {dominio, repositorio} = site;
  const semResposta = motivo => ({dominio, desfecho: "sem_resposta", motivo});
  try {
    const memoria = new Map();
    const arvore = sha => {
      if (!memoria.has(sha)) memoria.set(sha, api(repositorio + "/git/trees/" + sha + "?recursive=1").then(a => {
        if (a.truncated) throw Object.assign(new Error("O GitHub entregou a lista de arquivos pela metade."), {status: 0});
        return new Map(a.tree.filter(x => x.type === "blob" && x.mode !== "120000" && servido(x.path)).map(x => [x.path, {impressao: x.sha, bytes: x.size}]));
      }));
      return memoria.get(sha);
    };
    const [commits, registro] = await Promise.all([api(repositorio + "/commits?sha=main&per_page=100"), api(repositorio + "/deployments?environment=github-pages&per_page=100")]);
    const topo = commits[0], publicado = await arvore(topo.sha);

    let coletor = false;
    const ler = async (caminho, direto) => {
      const r = await buscar(dominio, caminho, direto);
      if (r.bytes && caminho === INICIO) coletor = r.bytes.includes(COLETOR);
      return r.bytes ? {http: 200, noAr: {impressao: impressaoDoArquivo(r.bytes), bytes: r.bytes.length}} : r;
    };
    // O GitHub registra também a publicação que falhou e a que ainda está em andamento. Foi ao ar a «success», que está valendo, e a «inactive», que já
    // deu lugar a outra.
    const foiAoAr = async p => ["success", "inactive"].includes((await api(repositorio + "/deployments/" + p.id + "/statuses?per_page=1"))[0]?.state);
    const seExiste = sha => arvore(sha).catch(e => { if (e.status === 404 || e.status === 422) return null; throw e; });
    // A página inicial diz se a sonda está sendo recebida: falha ou recusa ali é «não deu para olhar». Página que não existe ou leva
    // a outro lugar já é resposta, e conta como diferença.
    const inicio = await ler(INICIO);
    if (inicio.falha || (inicio.http >= 400 && inicio.http !== 404 && inicio.http !== 410)) return semResposta("A página inicial " + (inicio.falha ?? "respondeu " + inicio.http) + ".");

    // O site inteiro é lido quando não há base (primeira rodada, ou histórico reescrito) e quando sobrou pendência que o roteiro não leva.
    const base = !site.base ? null : site.base === topo.sha ? publicado : await seExiste(site.base);
    const novidades = caminhosDe(entre(base ?? new Map(), publicado)), inteiro = !base || site.tudo;
    const mudancas = inteiro ? [...new Set([...publicado.keys(), ...novidades])] : novidades;
    // Reexecutar uma publicação antiga devolve a versão velha ao ar sem mexer no main. Enquanto a última publicação não for a do
    // topo, o que separa as duas é lido em toda rodada, junto com o início e com o que mudou desde a base.
    const ultima = registro[0] && registro[0].sha !== topo.sha && await seExiste(registro[0].sha);
    const sempre = new Set([INICIO, ...novidades, ...(ultima ? caminhosDe(entre(ultima, publicado)) : [])]);
    // Pendências da rodada anterior: o que estava diferente, com o que se viu no ar, e quem não respondeu, sem nada.
    const pendentes = new Map(site.reler.map(({caminho, http, noAr}) => [caminho, http ? {http, noAr} : null]));
    const caminhos = [...publicado.keys()].sort(), voltas = {}, plano = new Set([...mudancas, ...sempre, ...pendentes.keys()]);
    const passou = Math.max(RITMO, agora() - (site.conferidoEm ?? agora()));
    for (const classe of ["texto", "midia"]) {
      const t = inteiro ? {caminhos: [], ate: null, fechou: true} : trecho(caminhos.filter(c => classeDe(c) === classe), site.voltas?.[classe], Math.min(1, passou / VOLTA[classe]));
      for (const c of t.caminhos) plano.add(c);
      voltas[classe] = {ate: t.ate, fechou: t.fechou};
    }
    plano.delete(INICIO);

    const lidos = await emParalelo([...plano], c => ler(c));
    lidos.set(INICIO, inicio);
    // Se a maior parte não respondeu, ninguém viu o site nesta rodada: não dá para dizer que está fechado nem que rompeu.
    if ([...lidos.values()].filter(r => r.falha).length * 2 > lidos.size) return semResposta("A maior parte dos arquivos não respondeu.");
    const julgar = (caminho, r) => {
      const quer = publicado.get(caminho);
      if (r.falha) return "sem resposta";
      if (r.http !== 200) return quer ? {tipo: "sumiu", http: r.http, noAr: null} : null;
      if (!quer) return {tipo: "sobrou", http: 200, noAr: r.noAr};
      return r.noAr.impressao === quer.impressao ? null : {tipo: "mudou", http: 200, noAr: r.noAr};
    };
    const veredito = new Map([...lidos].map(([c, r]) => [c, julgar(c, r)]));
    const suspeitos = [...veredito].filter(([, v]) => v?.tipo).map(([c]) => c);
    if (suspeitos.length) {
      await pausa(SEGUNDA_LEITURA);
      // Silêncio não conserta nada: o que foi visto diferente e depois não respondeu continua como foi visto, sem confirmação.
      for (const [c, r] of await emParalelo(suspeitos, x => ler(x, true))) veredito.set(c, r.falha ? {...veredito.get(c), respondeu: false} : julgar(c, r));
    }
    for (const [c, visto] of pendentes) if (visto && veredito.get(c) === "sem resposta") {
      const v = julgar(c, visto);
      if (v) veredito.set(c, {...v, respondeu: false});
    }

    const diferentes = [...veredito].filter(([, v]) => v?.tipo), mudos = [...veredito].filter(([, v]) => v === "sem resposta").map(([c]) => c);
    // Uma volta só está completa quando todos os arquivos dela foram lidos.
    for (const classe of ["texto", "midia"]) voltas[classe].fechou &&= !mudos.some(c => classeDe(c) === classe);
    // Publicação que chega no meio mistura duas versões na mesma leitura. Quem julga é a próxima rodada.
    if (diferentes.length && (await api(repositorio + "/commits?sha=main&per_page=1"))[0].sha !== topo.sha) return semResposta("Uma publicação chegou no meio da leitura.");
    const versao = new Map();
    if (diferentes.some(([, v]) => v.tipo === "mudou")) {
      // Só vale publicação que está no main, uma vez cada: um registro avulso não transforma conteúdo estranho em versão conhecida.
      const anteriores = registro.filter((p, i) => p.sha !== topo.sha && commits.some(c => c.sha === p.sha) && registro.findIndex(o => o.sha === p.sha) === i);
      // As que falharam não ocupam o lugar das que foram ao ar: três falhas seguidas fariam a versão que está valendo passar por conteúdo estranho.
      const noArAntes = [];
      for (const p of anteriores) { if (noArAntes.length === VERSOES_CONHECIDAS) break; if (await foiAoAr(p).catch(() => true)) noArAntes.push(p); }
      for (const p of noArAntes) {
        const velha = await arvore(p.sha).catch(() => new Map());
        for (const [c, v] of diferentes) if (v.tipo === "mudou" && !versao.has(c) && velha.get(c)?.impressao === v.noAr.impressao) versao.set(c, {commit: p.sha, em: Date.parse(p.created_at)});
      }
    }
    const lista = diferentes.map(([caminho, v]) => ({caminho, tipo: v.tipo, http: v.http, publicado: publicado.get(caminho) ?? null, noAr: v.noAr, versao: versao.get(caminho) ?? null, respondeu: v.respondeu ?? true}))
      // Conteúdo que não é de nenhuma publicação conhecida vem primeiro, e depois a página inicial: é o que mais importa ver, e assim nunca fica fora da lista cortada.
      .sort((a, b) => conteudoEstranho(b) - conteudoEstranho(a) || (b.caminho === "index.html") - (a.caminho === "index.html") || (a.caminho < b.caminho ? -1 : 1));
    const cabem = new Set([...lista.slice(0, LISTA_MAX).map(d => d.caminho), ...mudos.slice(0, LISTA_MAX)]);

    return {
      dominio, desfecho: "lido", coletor,
      // A data do commit vem do relógio de quem publicou; fora do possível, vale o limite.
      referencia: {commit: topo.sha, commitEm: Math.min(agora(), Math.max(DESDE, Date.parse(topo.commit.committer.date))), publicadaEm: Date.parse(registro.find(p => p.sha === topo.sha)?.created_at) || null,
        arquivos: publicado.size, bytes: [...publicado.values()].reduce((s, a) => s + a.bytes, 0)},
      impressoes: {publicado: impressaoDoSite(publicado), noAr: impressaoDoSite(publicado, new Map(diferentes.map(([c, v]) => [c, v.noAr?.impressao ?? null])))},
      mudancas: {total: mudancas.length, conferidas: mudancas.filter(c => veredito.get(c) === null).length},
      lidos: {arquivos: lidos.size, bytes: [...lidos.values()].reduce((s, r) => s + (r.noAr?.bytes || 0), 0), semResposta: mudos.length},
      mudos: mudos.slice(0, LISTA_MAX), voltas,
      // Pendência que não coube e que a próxima rodada não leria por conta própria. Só ela obriga a reler o site inteiro.
      relerTudo: [...diferentes.map(([c]) => c), ...mudos].some(c => !cabem.has(c) && !sempre.has(c)),
      diferencas: {total: lista.length, lista: lista.slice(0, LISTA_MAX)},
      publicacoes: await publicacoesNovas({site, registro, commits, arvore, foiAoAr, api, agora: agora()})
    };
  } catch (e) {
    if (e?.status !== undefined) return semResposta(e.message);
    // Defeito da própria sonda: aparece no registro da execução, e no painel como «não deu para olhar».
    console.error("lacre: " + dominio + ": " + (e?.stack ?? e));
    return semResposta("A leitura parou antes do fim.");
  }
}
