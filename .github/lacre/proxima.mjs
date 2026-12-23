// Marca a próxima rodada do Lacre. O agendamento do GitHub não é pontual: em 22/12/2026 o Farol pedia 96 rodadas por dia e
// recebia de uma a seis. Por isso cada rodada espera meia hora, no ambiente «lacre-ritmo», e chama a seguinte. O agendamento
// continua ligado só para recomeçar a corrente se ela parar.
import {fileURLToPath} from "node:url";

const ESPERA_MINIMA = 20 * 60000;

export async function proxima({requisitar = fetch, ambiente = process.env, agora = Date.now, pausa = ms => new Promise(r => setTimeout(r, ms))} = {}) {
  // Uma falha passageira do GitHub não pode parar a corrente: são três tentativas. Um disparo repetido não cria outra corrente.
  async function github(rota, corpo) {
    for (let n = 0;; n++) {
      const r = await requisitar("https://api.github.com/repos/" + ambiente.GITHUB_REPOSITORY + "/actions/workflows/lacre.yml" + rota, {method: corpo ? "POST" : "GET",
        headers: {accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", authorization: "Bearer " + ambiente.GITHUB_TOKEN},
        body: corpo && JSON.stringify(corpo), signal: AbortSignal.timeout(20000)}).catch(() => null);
      if (r?.ok) return r;
      if (n >= 2 || (r && r.status < 500 && r.status !== 429)) throw new Error("O GitHub não aceitou " + rota + " (" + (r?.status ?? "falha de rede") + ").");
      await pausa(5000 * (n + 1));
    }
  }
  const {workflow_runs: execucoes} = await (await github("/runs?branch=main&per_page=20")).json();
  const esta = execucoes.find(e => String(e.id) === ambiente.GITHUB_RUN_ID);
  if (!esta) throw new Error("O GitHub não achou esta execução.");
  // Entre as que ainda não terminaram, só a mais nova chama a seguinte: assim nunca há duas correntes.
  if (execucoes.some(e => e.status !== "completed" && e.id > esta.id)) return "Há uma rodada mais nova; a próxima é dela.";
  // Sem a espera ligada no ambiente, a corrente rodaria sem intervalo. Ela para aqui, e o agendamento continua.
  if (agora() - Date.parse(esta.run_started_at) < ESPERA_MINIMA) throw new Error("A espera do ambiente lacre-ritmo não está ligada. A próxima rodada não foi marcada.");
  await github("/dispatches", {ref: "main"});
  return "Próxima rodada marcada.";
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  proxima().then(console.log, e => { console.error(e.message); process.exitCode = 1; });
}
