// Uma rodada do Lacre no GitHub Actions: pede o roteiro ao serviço, lê os sites e entrega a leitura.
// A identidade é a temporária desta execução; não há senha guardada em lugar nenhum.
import {fileURLToPath} from "node:url";
import {conferirSite, criarApi, criarBusca} from "./conferir.mjs";

const SERVICO = "https://orquestrator-contagem.netlify.app/api/lacre";
// Os sites são lidos ao mesmo tempo, cada um com o seu prazo: um que trava fica sem leitura e não leva os outros junto.
const PRAZO = 8 * 60000;

export async function rodada({requisitar = fetch, ambiente = process.env, pausa = ms => new Promise(r => setTimeout(r, ms)), prazo = PRAZO} = {}) {
  async function identidade() {
    const u = new URL(ambiente.ACTIONS_ID_TOKEN_REQUEST_URL);
    if (u.protocol !== "https:" || !u.hostname.endsWith(".actions.githubusercontent.com")) throw new Error("Emissor de execução inválido.");
    u.searchParams.set("audience", "urn:orquestrator:lacre:sonda");
    const r = await requisitar(u.href, {headers: {authorization: "Bearer " + ambiente.ACTIONS_ID_TOKEN_REQUEST_TOKEN}, redirect: "error", signal: AbortSignal.timeout(10000)});
    if (!r.ok) throw new Error("O GitHub não deu identidade a esta execução (" + r.status + ").");
    const {value} = await r.json();
    if (typeof value !== "string" || !value) throw new Error("Identidade da execução ausente.");
    return value;
  }
  async function servico(rota, corpo) {
    for (let n = 0;; n++) {
      // Uma identidade nova por tentativa: a leitura pode demorar mais do que a validade da primeira.
      const authorization = "Bearer " + await identidade();
      const r = await requisitar(SERVICO + rota, {method: corpo ? "POST" : "GET", headers: {authorization, ...(corpo ? {"content-type": "application/json"} : {})},
        body: corpo && JSON.stringify(corpo), redirect: "error", signal: AbortSignal.timeout(25000)}).catch(() => null);
      if (r?.ok) return r.json();
      if (n >= 2 || (r && r.status < 500 && r.status !== 429)) throw new Error("O serviço não aceitou " + rota + " (" + (r?.status ?? "falha de rede") + ").");
      await pausa(2000 * (n + 1));
    }
  }

  const {sites: roteiro} = await servico("/roteiro");
  const silencios = new Map(); let espera = 0;
  const api = criarApi({token: ambiente.GITHUB_TOKEN, requisitar, pausa});
  const buscar = criarBusca({requisitar, pausa, aoCalar: motivo => silencios.set(motivo, (silencios.get(motivo) ?? 0) + 1), aoEsperar: ms => { espera += ms; }});
  const sites = await Promise.all(roteiro.map(site => new Promise(pronto => {
    const relogio = setTimeout(pronto, prazo, {dominio: site.dominio, desfecho: "sem_resposta", motivo: "A leitura não terminou a tempo."});
    conferirSite(site, {api, buscar, pausa}).then(r => { clearTimeout(relogio); pronto(r); });
  })));
  await servico("/sonda", {id: ambiente.GITHUB_RUN_ID + ":" + ambiente.GITHUB_RUN_ATTEMPT, em: Date.now(), sites});
  // O registro da execução é público: diz que a rodada chegou e, se houve silêncio, quanto e por quê, sem dizer de que site. O resultado de cada um fica no painel.
  return "Rodada entregue: " + sites.length + " sites, " + sites.reduce((s, x) => s + (x.lidos?.arquivos ?? 0), 0) + " arquivos lidos."
    + [...silencios].map(([motivo, n]) => " " + n + " sem resposta (" + motivo + ").").join("") + (espera ? " O GitHub pediu calma: " + espera / 1000 + " segundos de espera." : "");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  // Depois da entrega, um site que ainda esteja travado não segura a máquina.
  rodada().then(texto => { console.log(texto); process.exit(0); }, e => { console.error(e.message); process.exit(1); });
}
