import { initializeApp } from "https://www.gstatic.com/firebasejs/10.13.0/firebase-app.js";
import {
  getAuth,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signOut,
} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-auth.js";
import {
  getFirestore,
  collection,
  doc,
  addDoc,
  deleteDoc,
  getDoc,
  onSnapshot,
  query,
  orderBy,
  writeBatch,
  setDoc,
} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-firestore.js";

import { firebaseConfig, householdId, pessoas, categorias } from "./firebase-config.js";
import {
  competenciaDaCompra,
  gerarCompetenciasParceladas,
  nomeMesCompetencia,
} from "./fatura.js";

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

// ---------- ESTADO EM MEMÓRIA ----------
let uid = null;
let cartoes = [];      // [{id, nome, virada, vencimento}]
let lancamentos = [];  // [{id, descricao, valor, dataCompra, owner, pagamento, cartaoId, competencia, parcelaAtual, parcelasTotal, groupId}]
let salariosPorMes = {}; // { "2026-09": { "Eu": 5000, "Parceiro(a)": 4500 }, ... }
let categoriasDb = []; // [{id, nome}] — cadastradas pelo usuário; se vazio, usa a lista padrão do config
let statusFaturas = {}; // { "cartaoId_2026-10": true (paga) | false (marcada como não paga) }
let liquidacoes = []; // [{id, pessoa, valor, data}] — pagamentos recebidos de terceiros
let registrosSaude = [];
let contasRecorrentes = [];
let cartoesCarregados = false;
let mesSelecionado = formatoAnoMes(new Date());
let mesContasRecorrentes = formatoAnoMes(new Date());
let categoriaFiltro = "todas";

function formatoAnoMes(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}
function formatarMoeda(v) {
  return v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

/**
 * Quanto do limite de um cartão está "comprometido" num determinado mês:
 * soma de todas as parcelas (de qualquer compra, feita em qualquer mês)
 * cuja competência ainda não chegou/passou até esse mês — ou seja, ainda
 * não foram pagas. Assim que o mês da parcela passa (a fatura é paga),
 * ela para de contar e o limite "volta".
 */
function limiteUsadoNoMes(cartaoId, mes) {
  return lancamentos
    .filter((l) => l.pagamento === "credito" && l.cartaoId === cartaoId)
    .filter((l) => {
      const chave = `${cartaoId}_${l.competencia}`;
      // Se essa fatura foi marcada manualmente (paga ou não), isso manda
      // mais que a regra padrão de data — permite liberar o limite antes
      // da hora (já paguei) ou manter comprometido mesmo passado o mês
      // (esqueci de pagar).
      if (chave in statusFaturas) return !statusFaturas[chave];
      return l.competencia >= mes;
    })
    .reduce((s, l) => s + l.valor, 0);
}

// ---------- AUTENTICAÇÃO ----------
const telaCarregando = document.getElementById("tela-carregando");
const telaLogin = document.getElementById("tela-login");
const telaApp = document.getElementById("app");
const formLogin = document.getElementById("form-login");
const loginErro = document.getElementById("login-erro");

formLogin.addEventListener("submit", async (e) => {
  e.preventDefault();
  loginErro.hidden = true;
  const email = document.getElementById("login-email").value;
  const senha = document.getElementById("login-senha").value;
  try {
    await signInWithEmailAndPassword(auth, email, senha);
  } catch (err) {
    mostrarErroLogin(err);
  }
});

document.getElementById("btn-cadastrar").addEventListener("click", async () => {
  loginErro.hidden = true;
  const email = document.getElementById("login-email").value;
  const senha = document.getElementById("login-senha").value;
  if (!email || !senha) {
    loginErro.textContent = "Preencha e-mail e senha para criar a conta.";
    loginErro.hidden = false;
    return;
  }
  try {
    await createUserWithEmailAndPassword(auth, email, senha);
  } catch (err) {
    mostrarErroLogin(err);
  }
});

function mostrarErroLogin(err) {
  const mapa = {
    "auth/invalid-email": "E-mail inválido.",
    "auth/user-not-found": "Usuário não encontrado.",
    "auth/wrong-password": "Senha incorreta.",
    "auth/invalid-credential": "E-mail ou senha incorretos.",
    "auth/email-already-in-use": "Já existe uma conta com esse e-mail — tente entrar.",
    "auth/weak-password": "A senha precisa ter pelo menos 6 caracteres.",
  };
  loginErro.textContent = mapa[err.code] || "Não foi possível entrar. Tente de novo.";
  loginErro.hidden = false;
}

document.getElementById("btn-sair").addEventListener("click", () => signOut(auth));

let unsubCartoes = null;
let unsubLancamentos = null;
let unsubSalarios = null;
let unsubCategorias = null;
let unsubFaturas = null;
let unsubLiquidacoes = null;
let unsubSaude = null;
let unsubContasRecorrentes = null;

onAuthStateChanged(auth, (user) => {
  telaCarregando.hidden = true;
  if (user) {
    uid = user.uid;
    telaLogin.hidden = true;
    telaApp.hidden = false;
    cartoesCarregados = false;
    const nomeUsuario = (user.email || "?").split("@")[0];
    document.getElementById("user-nome").textContent = nomeUsuario;
    document.getElementById("user-avatar").textContent = nomeUsuario.charAt(0);
    iniciarListeners();
  } else {
    uid = null;
    telaApp.hidden = true;
    telaLogin.hidden = false;
    if (unsubCartoes) unsubCartoes();
    if (unsubLancamentos) unsubLancamentos();
    if (unsubSalarios) unsubSalarios();
    if (unsubCategorias) unsubCategorias();
    if (unsubFaturas) unsubFaturas();
    if (unsubLiquidacoes) unsubLiquidacoes();
    if (unsubSaude) unsubSaude();
    if (unsubContasRecorrentes) unsubContasRecorrentes();
    cartoes = [];
    lancamentos = [];
    salariosPorMes = {};
    categoriasDb = [];
    statusFaturas = {};
    liquidacoes = [];
    registrosSaude = [];
    contasRecorrentes = [];
    cartoesCarregados = false;
    renderizarRelatorioSaude();
    renderizarHistoricoSaude();
    renderizarContasRecorrentes();
  }
});

function iniciarListeners() {
  const refCartoes = query(collection(db, "households", householdId, "cards"), orderBy("nome"));
  unsubCartoes = onSnapshot(refCartoes, (snap) => {
    cartoes = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    cartoesCarregados = true;
    renderizarCartoes();
    preencherSelectCartoes();
    preencherSelectCartoesRecorrentes();
    renderizarResumo();
    renderizarLancamentos();
    renderizarContasRecorrentes();
    garantirLancamentosFixos();
  });

  const refLanc = query(collection(db, "households", householdId, "expenses"), orderBy("dataCompra", "desc"));
  unsubLancamentos = onSnapshot(refLanc, (snap) => {
    lancamentos = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    renderizarLancamentos();
    renderizarResumo();
    renderizarPlanilha();
    renderizarContasRecorrentes();
  });

  const refSalarios = collection(db, "households", householdId, "salarios");
  unsubSalarios = onSnapshot(refSalarios, (snap) => {
    salariosPorMes = {};
    snap.docs.forEach((d) => {
      salariosPorMes[d.id] = d.data().valores || {};
    });
    renderizarPlanilha();
    renderizarResumo();
  });

  const refFaturas = collection(db, "households", householdId, "faturas_status");
  unsubFaturas = onSnapshot(refFaturas, (snap) => {
    statusFaturas = {};
    snap.docs.forEach((d) => {
      statusFaturas[d.id] = d.data().pago;
    });
    renderizarResumo();
  });

  const refLiquidacoes = collection(db, "households", householdId, "liquidacoes");
  unsubLiquidacoes = onSnapshot(refLiquidacoes, (snap) => {
    liquidacoes = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    renderizarResumo();
  });

  const refCategorias = query(collection(db, "households", householdId, "categorias"), orderBy("nome"));
  unsubCategorias = onSnapshot(refCategorias, (snap) => {
    categoriasDb = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    renderizarPillsCategoria();
    renderizarListaCategorias();
    renderizarLancamentos();
    preencherCategoriasRecorrentes();
  });

  const refSaude = query(collection(db, "households", householdId, "injection_tracking"));
  unsubSaude = onSnapshot(
    refSaude,
    (snap) => {
      registrosSaude = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      renderizarRelatorioSaude();
      renderizarHistoricoSaude();
    },
    () => {
      registrosSaude = [];
      renderizarRelatorioSaude();
      renderizarHistoricoSaude();
      mostrarFeedbackSaude("Não foi possível carregar os registros de saúde.", true);
    }
  );

  const refContasRecorrentes = collection(db, "households", householdId, "recurring_accounts");
  unsubContasRecorrentes = onSnapshot(
    refContasRecorrentes,
    (snap) => {
      contasRecorrentes = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      renderizarContasRecorrentes();
      if (cartoesCarregados) garantirLancamentosFixos();
    },
    (error) => {
      console.error("Erro ao carregar contas recorrentes:", error);
      mostrarFeedbackRecorrente("Não foi possível carregar as contas recorrentes.", true);
    }
  );
}

// ---------- NAVEGAÇÃO ENTRE TELAS ----------
const navItens = document.querySelectorAll(".nav-item[data-view]");
const views = {
  resumo: document.getElementById("view-resumo"),
  planilha: document.getElementById("view-planilha"),
  lancamentos: document.getElementById("view-lancamentos"),
  cartoes: document.getElementById("view-cartoes"),
  saude: document.getElementById("view-saude"),
  recorrentes: document.getElementById("view-recorrentes"),
};
navItens.forEach((btn) => {
  btn.addEventListener("click", () => {
    navItens.forEach((b) => b.classList.remove("ativo"));
    btn.classList.add("ativo");
    Object.values(views).forEach((v) => (v.hidden = true));
    views[btn.dataset.view].hidden = false;
  });
});

// ---------- CONTAS FIXAS E RECORRENTES ----------
const formContaRecorrente = document.getElementById("form-conta-recorrente");
const feedbackRecorrente = document.getElementById("recorrente-feedback");
const botaoSalvarRecorrente = formContaRecorrente.querySelector('button[type="submit"]');
const tipoContaRecorrente = document.getElementById("recorrente-tipo");
const valorFixoRecorrente = document.getElementById("recorrente-valor-fixo");
const linhaValorFixoRecorrente = document.getElementById("recorrente-valor-fixo-linha");
const pagamentoRecorrente = document.getElementById("recorrente-pagamento");
const linhaCartaoRecorrente = document.getElementById("recorrente-cartao-linha");
const cartaoRecorrente = document.getElementById("recorrente-cartao");
const mesRecorrenteInput = document.getElementById("recorrente-mes");

function mostrarFeedbackRecorrente(mensagem, erro = false) {
  feedbackRecorrente.textContent = mensagem;
  feedbackRecorrente.classList.toggle("recorrente-feedback--erro", erro);
  feedbackRecorrente.hidden = !mensagem;
}

function preencherCategoriasRecorrentes() {
  const select = document.getElementById("recorrente-categoria");
  const selecionada = select.value;
  const nomes = categoriasDb.length ? categoriasDb.map((categoria) => categoria.nome) : categorias;
  select.innerHTML =
    '<option value="">Selecione uma categoria</option>' +
    nomes.map((nome) => `<option value="${escapeHtml(nome)}">${escapeHtml(nome)}</option>`).join("");
  if (nomes.includes(selecionada)) select.value = selecionada;
}

function preencherResponsaveisRecorrentes() {
  const select = document.getElementById("recorrente-responsavel");
  select.innerHTML =
    '<option value="">Selecione uma pessoa</option>' +
    pessoas.map((pessoa) => `<option value="${escapeHtml(pessoa)}">${escapeHtml(pessoa)}</option>`).join("");
}

function preencherSelectCartoesRecorrentes() {
  const selecionado = cartaoRecorrente.value;
  cartaoRecorrente.innerHTML =
    '<option value="">Selecione um cartão</option>' +
    cartoes
      .map((cartao) => `<option value="${escapeHtml(cartao.id)}">${escapeHtml(cartao.nome)}</option>`)
      .join("");
  if (cartoes.some((cartao) => cartao.id === selecionado)) cartaoRecorrente.value = selecionado;
}

function atualizarCamposRecorrentes() {
  const fixa = tipoContaRecorrente.value === "fixa";
  linhaValorFixoRecorrente.hidden = !fixa;
  valorFixoRecorrente.required = fixa;
  const usaCredito = pagamentoRecorrente.value === "credito";
  linhaCartaoRecorrente.hidden = !usaCredito;
  cartaoRecorrente.required = usaCredito;
}

preencherResponsaveisRecorrentes();
preencherCategoriasRecorrentes();
preencherSelectCartoesRecorrentes();
mesRecorrenteInput.value = mesContasRecorrentes;
document.getElementById("recorrente-inicio").value = mesContasRecorrentes;
atualizarCamposRecorrentes();

tipoContaRecorrente.addEventListener("change", atualizarCamposRecorrentes);
pagamentoRecorrente.addEventListener("change", atualizarCamposRecorrentes);
mesRecorrenteInput.addEventListener("change", () => {
  mesContasRecorrentes = mesRecorrenteInput.value || formatoAnoMes(new Date());
  renderizarContasRecorrentes();
});

formContaRecorrente.addEventListener("submit", async (e) => {
  e.preventDefault();
  mostrarFeedbackRecorrente("");
  const descricao = document.getElementById("recorrente-descricao").value.trim();
  const tipo = tipoContaRecorrente.value;
  const diaVencimento = Number(document.getElementById("recorrente-vencimento").value);
  const inicioEm = document.getElementById("recorrente-inicio").value;
  const pagamento = pagamentoRecorrente.value;
  const cartaoId = pagamento === "credito" ? cartaoRecorrente.value : null;
  const valorFixo = Number(valorFixoRecorrente.value);

  if (!descricao || !inicioEm || !diaVencimento || diaVencimento < 1 || diaVencimento > 31) {
    mostrarFeedbackRecorrente("Preencha o nome, o início e um dia de vencimento válido.", true);
    return;
  }
  if (tipo === "fixa" && (!Number.isFinite(valorFixo) || valorFixo <= 0)) {
    mostrarFeedbackRecorrente("Informe um valor fixo válido.", true);
    return;
  }
  if (pagamento === "credito" && !cartoes.some((cartao) => cartao.id === cartaoId)) {
    mostrarFeedbackRecorrente("Selecione um cartão cadastrado para esta conta.", true);
    return;
  }
  if (!uid) {
    mostrarFeedbackRecorrente("Entre na sua conta para cadastrar a recorrência.", true);
    return;
  }
  if (
    contasRecorrentes.some(
      (conta) => conta.ativo && conta.descricao.toLocaleLowerCase() === descricao.toLocaleLowerCase()
    )
  ) {
    mostrarFeedbackRecorrente("Já existe uma conta ativa com esse nome.", true);
    return;
  }

  const novaConta = {
    descricao,
    tipo,
    valorFixo: tipo === "fixa" ? valorFixo : null,
    diaVencimento,
    inicioEm,
    ativo: true,
    owner: document.getElementById("recorrente-responsavel").value,
    categoria: document.getElementById("recorrente-categoria").value,
    pagamento,
    cartaoId,
    criadoPorEmail: auth.currentUser?.email || "",
  };
  if (!novaConta.owner || !novaConta.categoria) {
    mostrarFeedbackRecorrente("Selecione o responsável e a categoria.", true);
    return;
  }

  botaoSalvarRecorrente.disabled = true;
  try {
    await addDoc(collection(db, "households", householdId, "recurring_accounts"), novaConta);
    formContaRecorrente.reset();
    document.getElementById("recorrente-inicio").value = formatoAnoMes(new Date());
    atualizarCamposRecorrentes();
    mostrarFeedbackRecorrente("Conta recorrente cadastrada.");
  } catch (error) {
    console.error("Erro ao cadastrar conta recorrente:", error);
    mostrarFeedbackRecorrente("Não foi possível cadastrar a conta. Verifique a conexão e tente novamente.", true);
  } finally {
    botaoSalvarRecorrente.disabled = false;
  }
});

function incrementarAnoMes(mes) {
  const [ano, numeroMes] = mes.split("-").map(Number);
  const proximo = new Date(ano, numeroMes, 1);
  return formatoAnoMes(proximo);
}

function dataVencimentoRecorrente(mes, dia) {
  const [ano, numeroMes] = mes.split("-").map(Number);
  const ultimoDia = new Date(ano, numeroMes, 0).getDate();
  return `${mes}-${String(Math.min(dia, ultimoDia)).padStart(2, "0")}`;
}

function idLancamentoRecorrente(contaId, mes) {
  return `recorrente_${contaId}_${mes}`;
}

function dadosLancamentoRecorrente(conta, mes, valor) {
  const dataCompra = dataVencimentoRecorrente(mes, conta.diaVencimento);
  let competencia = mes;
  let cartaoId = null;
  if (conta.pagamento === "credito") {
    const cartao = cartoes.find((item) => item.id === conta.cartaoId);
    if (!cartao) throw new Error(`O cartão da conta "${conta.descricao}" não está disponível.`);
    cartaoId = cartao.id;
    competencia = competenciaDaCompra(dataCompra, cartao.virada, cartao.vencimento);
  }
  return {
    descricao: conta.descricao,
    valor,
    dataCompra,
    owner: conta.owner,
    categoria: conta.categoria,
    pagamento: conta.pagamento || "debito",
    cartaoId,
    competencia,
    parcelaAtual: 1,
    parcelasTotal: 1,
    groupId: null,
    recorrenciaId: conta.id,
    recorrenciaMes: mes,
    criadoPorEmail: auth.currentUser?.email || "",
  };
}

async function garantirLancamentosFixos() {
  if (!uid || !cartoesCarregados) return;
  const mesAtual = formatoAnoMes(new Date());
  const falhas = [];
  for (const conta of contasRecorrentes) {
    if (conta.tipo !== "fixa") continue;
    const mesFinal = conta.ativo ? mesAtual : conta.encerradaEm;
    if (!mesFinal || !conta.inicioEm || conta.inicioEm > mesFinal) continue;

    for (let mes = conta.inicioEm; mes <= mesFinal; mes = incrementarAnoMes(mes)) {
      const id = idLancamentoRecorrente(conta.id, mes);
      if (lancamentos.some((lancamento) => lancamento.id === id)) continue;
      try {
        const referencia = doc(db, "households", householdId, "expenses", id);
        const existente = await getDoc(referencia);
        if (existente.exists()) continue;
        await setDoc(referencia, dadosLancamentoRecorrente(conta, mes, Number(conta.valorFixo)));
      } catch (error) {
        console.error(`Erro ao gerar lançamento recorrente para "${conta.descricao}":`, error);
        falhas.push(conta.descricao);
        break;
      }
    }
  }
  if (falhas.length) {
    mostrarFeedbackRecorrente(
      `Não foi possível gerar automaticamente: ${[...new Set(falhas)].join(", ")}. Confira cartões e permissões.`,
      true
    );
  }
}

function renderizarContasRecorrentes() {
  const listaMes = document.getElementById("lista-contas-recorrentes");
  const listaEncerradas = document.getElementById("lista-contas-encerradas");
  if (!listaMes || !listaEncerradas) return;

  const ativasNoMes = contasRecorrentes
    .filter((conta) => conta.ativo && conta.inicioEm <= mesContasRecorrentes)
    .sort((a, b) => a.diaVencimento - b.diaVencimento || a.descricao.localeCompare(b.descricao));
  const encerradas = contasRecorrentes.filter((conta) => !conta.ativo);
  const mesAtual = formatoAnoMes(new Date());

  listaMes.innerHTML = ativasNoMes.length
    ? ativasNoMes
        .map((conta) => {
          const lancamento = lancamentos.find(
            (item) => item.recorrenciaId === conta.id && item.recorrenciaMes === mesContasRecorrentes
          );
          const vencimento = dataVencimentoRecorrente(mesContasRecorrentes, conta.diaVencimento);
          const valor = lancamento?.valor ?? (conta.tipo === "fixa" ? Number(conta.valorFixo) : null);
          const situacao =
            conta.tipo === "fixa"
              ? lancamento
                ? "Lançada automaticamente"
                : mesContasRecorrentes <= mesAtual
                  ? "Lançamento automático pendente"
                  : "Programada"
              : lancamento
                ? "Valor lançado neste mês"
                : "Informe o valor da conta neste mês";
          const valorHtml =
            conta.tipo === "fixa"
              ? `<strong class="recorrente-valor">${formatarMoeda(valor)}</strong>`
              : `<label class="recorrente-valor-campo">Valor deste mês (R$)
                   <input type="number" min="0.01" step="0.01" inputmode="decimal" data-valor-recorrente value="${lancamento ? escapeHtml(String(lancamento.valor)) : ""}" placeholder="Ex.: 150,00" />
                 </label>`;
          const botaoVariavel =
            conta.tipo === "variavel"
              ? `<button type="button" class="btn btn-primario btn-recorrente-lancar" data-salvar-recorrente="${escapeHtml(conta.id)}">${lancamento ? "Atualizar lançamento" : "Salvar valor e lançar"}</button>`
              : "";
          return `
            <article class="conta-recorrente">
              <div class="conta-recorrente-info">
                <h4>${escapeHtml(conta.descricao)}</h4>
                <span>${conta.tipo === "fixa" ? "Fixa" : "Variável"} · vence ${escapeHtml(formatarDataSaude(vencimento))} · ${escapeHtml(conta.categoria)}</span>
                <small>${situacao}</small>
              </div>
              <div class="conta-recorrente-acoes">
                ${valorHtml}
                ${botaoVariavel}
                <button type="button" class="btn-link btn-link-perigo" data-encerrar-recorrente="${escapeHtml(conta.id)}">Encerrar recorrência</button>
              </div>
            </article>`;
        })
        .join("")
    : '<p class="vazio">Nenhuma conta ativa para este mês.</p>';

  listaEncerradas.innerHTML = encerradas.length
    ? encerradas
        .map(
          (conta) => `
            <article class="conta-recorrente conta-recorrente--encerrada">
              <div class="conta-recorrente-info">
                <h4>${escapeHtml(conta.descricao)}</h4>
                <span>${conta.tipo === "fixa" ? "Fixa" : "Variável"} · encerrada após ${escapeHtml(conta.encerradaEm || "—")}</span>
              </div>
              <button type="button" class="btn-link" data-reativar-recorrente="${escapeHtml(conta.id)}">Reativar</button>
            </article>`
        )
        .join("")
    : '<p class="vazio">Nenhuma recorrência encerrada.</p>';
}

document.getElementById("lista-contas-recorrentes").addEventListener("click", async (e) => {
  const botaoSalvar = e.target.closest("[data-salvar-recorrente]");
  const botaoEncerrar = e.target.closest("[data-encerrar-recorrente]");
  if (botaoSalvar) {
    const conta = contasRecorrentes.find((item) => item.id === botaoSalvar.dataset.salvarRecorrente);
    const campoValor = botaoSalvar.closest(".conta-recorrente").querySelector("[data-valor-recorrente]");
    const valor = Number(campoValor.value);
    if (!conta || !Number.isFinite(valor) || valor <= 0) {
      mostrarFeedbackRecorrente("Informe um valor mensal válido.", true);
      return;
    }
    botaoSalvar.disabled = true;
    try {
      const id = idLancamentoRecorrente(conta.id, mesContasRecorrentes);
      await setDoc(
        doc(db, "households", householdId, "expenses", id),
        dadosLancamentoRecorrente(conta, mesContasRecorrentes, valor)
      );
      mostrarFeedbackRecorrente("Valor salvo nos lançamentos do mês.");
    } catch (error) {
      console.error("Erro ao salvar o valor recorrente:", error);
      mostrarFeedbackRecorrente("Não foi possível salvar o valor. Confira o cartão e tente novamente.", true);
    } finally {
      botaoSalvar.disabled = false;
    }
  } else if (botaoEncerrar) {
    const conta = contasRecorrentes.find((item) => item.id === botaoEncerrar.dataset.encerrarRecorrente);
    if (!conta || !window.confirm(`Encerrar a recorrência de "${conta.descricao}"?`)) return;
    try {
      await setDoc(
        doc(db, "households", householdId, "recurring_accounts", conta.id),
        { ativo: false, encerradaEm: formatoAnoMes(new Date()) },
        { merge: true }
      );
      mostrarFeedbackRecorrente("Recorrência encerrada.");
    } catch (error) {
      console.error("Erro ao encerrar conta recorrente:", error);
      mostrarFeedbackRecorrente("Não foi possível encerrar a recorrência.", true);
    }
  }
});

document.getElementById("lista-contas-encerradas").addEventListener("click", async (e) => {
  const botao = e.target.closest("[data-reativar-recorrente]");
  if (!botao) return;
  try {
    await setDoc(
      doc(db, "households", householdId, "recurring_accounts", botao.dataset.reativarRecorrente),
      { ativo: true, inicioEm: formatoAnoMes(new Date()), encerradaEm: null },
      { merge: true }
    );
    mostrarFeedbackRecorrente("Recorrência reativada a partir deste mês.");
  } catch (error) {
    console.error("Erro ao reativar conta recorrente:", error);
    mostrarFeedbackRecorrente("Não foi possível reativar a recorrência.", true);
  }
});

// ---------- APLICAÇÕES E MEDIDAS ----------
const metricasSaude = [
  { id: "peso", label: "Peso", unidade: "kg" },
  { id: "cinturaUmbigo", label: "Cintura no umbigo", unidade: "cm" },
  { id: "cinturaAcimaUmbigo", label: "Cintura acima do umbigo", unidade: "cm" },
  { id: "peito", label: "Peito", unidade: "cm" },
  { id: "bunda", label: "Bunda", unidade: "cm" },
  { id: "coxa", label: "Coxa", unidade: "cm" },
  { id: "pescoco", label: "Pescoço", unidade: "cm" },
  { id: "bracoDireito", label: "Braço direito", unidade: "cm" },
  { id: "bracoEsquerdo", label: "Braço esquerdo", unidade: "cm" },
];
const metricasLegadasSaude = [
  { id: "cintura", label: "Cintura (registro antigo)", unidade: "cm" },
  { id: "abdomen", label: "Abdômen (registro antigo)", unidade: "cm" },
  { id: "quadril", label: "Quadril (registro antigo)", unidade: "cm" },
  { id: "braco", label: "Braço (registro antigo)", unidade: "cm" },
];
const metricasRelatorioSaude = [...metricasSaude, ...metricasLegadasSaude];
const formSaude = document.getElementById("form-saude");
const inputDataSaude = document.getElementById("saude-data");
const feedbackSaude = document.getElementById("saude-feedback");
const botaoSalvarSaude = formSaude.querySelector('button[type="submit"]');
let pontoSaudeSelecionado = "";

function dataLocalISO() {
  const hoje = new Date();
  const mes = String(hoje.getMonth() + 1).padStart(2, "0");
  const dia = String(hoje.getDate()).padStart(2, "0");
  return `${hoje.getFullYear()}-${mes}-${dia}`;
}

inputDataSaude.value = dataLocalISO();

function mostrarFeedbackSaude(mensagem, erro = false) {
  feedbackSaude.textContent = mensagem;
  feedbackSaude.classList.toggle("saude-feedback--erro", erro);
  feedbackSaude.hidden = !mensagem;
}

document.querySelectorAll(".abdomen-ponto").forEach((botao) => {
  botao.addEventListener("click", () => {
    document.querySelectorAll(".abdomen-ponto").forEach((ponto) => {
      ponto.classList.remove("selecionado");
      ponto.setAttribute("aria-pressed", "false");
    });
    pontoSaudeSelecionado = botao.dataset.ponto;
    botao.classList.add("selecionado");
    botao.setAttribute("aria-pressed", "true");
    document.getElementById("saude-ponto-selecionado").textContent =
      `Ponto selecionado: ${pontoSaudeSelecionado}`;
    mostrarFeedbackSaude("");
  });
});

formSaude.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!pontoSaudeSelecionado) {
    mostrarFeedbackSaude("Selecione no desenho o local da aplicação.", true);
    return;
  }
  if (!uid) {
    mostrarFeedbackSaude("Entre na sua conta para salvar o registro.", true);
    return;
  }

  const registro = {
    data: inputDataSaude.value,
    ponto: pontoSaudeSelecionado,
  };
  metricasSaude.forEach(({ id }) => {
    const valor = document.getElementById(`saude-${id}`).value;
    if (valor !== "") registro[id] = Number(valor);
  });

  botaoSalvarSaude.disabled = true;
  try {
    await addDoc(collection(db, "households", householdId, "injection_tracking"), registro);
    formSaude.reset();
    inputDataSaude.value = dataLocalISO();
    pontoSaudeSelecionado = "";
    document.querySelectorAll(".abdomen-ponto").forEach((ponto) => {
      ponto.classList.remove("selecionado");
      ponto.setAttribute("aria-pressed", "false");
    });
    document.getElementById("saude-ponto-selecionado").textContent = "Nenhum ponto selecionado.";
    mostrarFeedbackSaude("Registro salvo.");
  } catch {
    mostrarFeedbackSaude("Não foi possível salvar. Verifique a conexão e tente novamente.", true);
  } finally {
    botaoSalvarSaude.disabled = false;
  }
});

function formatarDataSaude(data) {
  return new Date(`${data}T12:00:00`).toLocaleDateString("pt-BR");
}

function formatarValorSaude(valor) {
  return valor.toLocaleString("pt-BR", { maximumFractionDigits: 1 });
}

function temValorSaude(registro, metrica) {
  const valor = registro[metrica.id];
  return valor !== undefined && valor !== null && valor !== "" && Number.isFinite(Number(valor));
}

function renderizarResumoMedidasSaude() {
  const container = document.getElementById("saude-medidas-atuais");
  const registrosOrdenados = [...registrosSaude].sort(
    (a, b) => b.data.localeCompare(a.data) || b.id.localeCompare(a.id)
  );
  const metricasResumo = metricasSaude.concat(
    metricasLegadasSaude.filter((metrica) => registrosOrdenados.some((registro) => temValorSaude(registro, metrica)))
  );

  container.innerHTML = metricasResumo
    .map((metrica) => {
      const registro = registrosOrdenados.find((item) => temValorSaude(item, metrica));
      const valor = registro
        ? `${formatarValorSaude(Number(registro[metrica.id]))} ${metrica.unidade}`
        : "—";
      const data = registro ? formatarDataSaude(registro.data) : "Sem registro";
      return `
        <div class="saude-medida-atual">
          <span>${metrica.label}</span>
          <div><strong>${valor}</strong><small>${data}</small></div>
        </div>`;
    })
    .join("");
}

function renderizarRelatorioSaude() {
  const container = document.getElementById("saude-graficos");
  renderizarResumoMedidasSaude();
  const cartoes = metricasRelatorioSaude
    .map((metrica) => {
      const registros = registrosSaude
        .filter((registro) => temValorSaude(registro, metrica))
        .sort((a, b) => a.data.localeCompare(b.data) || a.id.localeCompare(b.id));
      if (registros.length === 0) return "";

      const valores = registros.map((registro) => Number(registro[metrica.id]));
      let menor = Math.min(...valores);
      let maior = Math.max(...valores);
      if (menor === maior) {
        menor -= 1;
        maior += 1;
      }
      const pontos = valores.map((valor, indice) => {
        const x = valores.length === 1 ? 140 : 12 + (indice * 256) / (valores.length - 1);
        const y = 10 + ((maior - valor) / (maior - menor)) * 52;
        return `${x},${y}`;
      });
      const primeiro = valores[0];
      const atual = valores[valores.length - 1];
      const variacao = atual - primeiro;
      const textoVariacao =
        registros.length === 1
          ? "Um registro"
          : `${variacao > 0 ? "+" : ""}${formatarValorSaude(variacao)} ${metrica.unidade} desde ${formatarDataSaude(registros[0].data)}`;

      return `
        <article class="saude-metrica">
          <div class="saude-metrica-topo">
            <h4>${metrica.label}</h4>
            <strong>${formatarValorSaude(atual)} <small>${metrica.unidade}</small></strong>
          </div>
          <p class="saude-variacao">${textoVariacao}</p>
          <svg class="saude-grafico" viewBox="0 0 280 72" role="img" aria-label="Gráfico de ${metrica.label}">
            <line x1="8" y1="66" x2="272" y2="66"></line>
            ${valores.length > 1 ? `<polyline points="${pontos.join(" ")}"></polyline>` : ""}
            <circle cx="${pontos[pontos.length - 1].split(",")[0]}" cy="${pontos[pontos.length - 1].split(",")[1]}" r="4"></circle>
          </svg>
          <p class="saude-contagem">${registros.length} ${registros.length === 1 ? "medição" : "medições"}</p>
        </article>`;
    })
    .filter(Boolean);

  container.innerHTML = cartoes.length
    ? cartoes.join("")
    : '<p class="vazio">Seus gráficos aparecerão quando houver medidas registradas.</p>';
}

function renderizarHistoricoSaude() {
  const container = document.getElementById("saude-historico");
  const registros = [...registrosSaude].sort(
    (a, b) => b.data.localeCompare(a.data) || b.id.localeCompare(a.id)
  );
  if (registros.length === 0) {
    container.innerHTML = '<p class="vazio">Nenhum registro ainda.</p>';
    return;
  }

  container.innerHTML = registros
    .map((registro) => {
      const medidas = metricasRelatorioSaude
        .filter((metrica) => temValorSaude(registro, metrica))
        .map(
          (metrica) =>
            `${metrica.label}: ${formatarValorSaude(Number(registro[metrica.id]))} ${metrica.unidade}`
        );
      return `
        <article class="saude-registro">
          <div class="saude-registro-info">
            <strong>${escapeHtml(formatarDataSaude(registro.data))}</strong>
            <span>Aplicação: ${escapeHtml(registro.ponto || "Local não informado")}</span>
            <span>${medidas.length ? medidas.map(escapeHtml).join(" · ") : "Sem medidas neste registro."}</span>
          </div>
          <button type="button" class="btn-excluir" data-excluir-saude="${escapeHtml(registro.id)}" aria-label="Excluir registro de ${escapeHtml(formatarDataSaude(registro.data))}">Excluir</button>
        </article>`;
    })
    .join("");
}

document.getElementById("saude-historico").addEventListener("click", async (e) => {
  const botao = e.target.closest("[data-excluir-saude]");
  if (!botao || !window.confirm("Excluir este registro?")) return;
  botao.disabled = true;
  try {
    await deleteDoc(doc(db, "households", householdId, "injection_tracking", botao.dataset.excluirSaude));
    mostrarFeedbackSaude("Registro excluído.");
  } catch {
    botao.disabled = false;
    mostrarFeedbackSaude("Não foi possível excluir o registro. Tente novamente.", true);
  }
});

// ---------- CARTÕES ----------
const formCartao = document.getElementById("form-cartao");
const cartaoErro = document.getElementById("cartao-erro");
const inputCartaoLimite = document.getElementById("cartao-limite");
const btnSalvarCartao = document.getElementById("btn-salvar-cartao");
const btnCancelarEdicaoCartao = document.getElementById("btn-cancelar-edicao-cartao");
aplicarMascaraDinheiro(inputCartaoLimite);

let cartaoEditandoId = null;

function entrarModoEdicaoCartao(c) {
  cartaoEditandoId = c.id;
  document.getElementById("cartao-nome").value = c.nome;
  document.getElementById("cartao-virada").value = c.virada;
  document.getElementById("cartao-vencimento").value = c.vencimento;
  inputCartaoLimite.value = c.limite > 0 ? formatarMascaraDinheiro(String(Math.round(c.limite * 100))) : "";
  btnSalvarCartao.textContent = "Salvar alterações";
  btnCancelarEdicaoCartao.hidden = false;
  document.getElementById("cartao-nome").scrollIntoView({ behavior: "smooth", block: "center" });
}

function sairModoEdicaoCartao() {
  cartaoEditandoId = null;
  formCartao.reset();
  btnSalvarCartao.textContent = "Adicionar cartão";
  btnCancelarEdicaoCartao.hidden = true;
}

btnCancelarEdicaoCartao.addEventListener("click", sairModoEdicaoCartao);

formCartao.addEventListener("submit", async (e) => {
  e.preventDefault();
  cartaoErro.hidden = true;
  const nome = document.getElementById("cartao-nome").value.trim();
  const virada = parseInt(document.getElementById("cartao-virada").value, 10);
  const vencimento = parseInt(document.getElementById("cartao-vencimento").value, 10);
  const limiteValor = lerValorMascarado(inputCartaoLimite);
  const limite = isNaN(limiteValor) ? 0 : limiteValor;

  if (!nome || !virada || !vencimento) return;
  if (virada < 1 || virada > 31 || vencimento < 1 || vencimento > 31) {
    cartaoErro.textContent = "Os dias devem estar entre 1 e 31.";
    cartaoErro.hidden = false;
    return;
  }

  if (cartaoEditandoId) {
    await setDoc(
      doc(db, "households", householdId, "cards", cartaoEditandoId),
      { nome, virada, vencimento, limite },
      { merge: true }
    );
    sairModoEdicaoCartao();
  } else {
    await addDoc(collection(db, "households", householdId, "cards"), {
      nome,
      virada,
      vencimento,
      limite,
      criadoPorEmail: auth.currentUser.email,
    });
    formCartao.reset();
  }
});

function renderizarCartoes() {
  const lista = document.getElementById("lista-cartoes");
  if (cartoes.length === 0) {
    lista.innerHTML = '<p class="vazio">Nenhum cartão cadastrado ainda.</p>';
    return;
  }
  lista.innerHTML = "";
  cartoes.forEach((c) => {
    const linha = document.createElement("div");
    linha.className = "linha-cartao";
    linha.innerHTML = `
      <div>
        <div class="linha-cartao-nome">${escapeHtml(c.nome)}</div>
        <div class="linha-cartao-datas">Vira dia ${c.virada} · vence dia ${c.vencimento}${c.limite ? ` · limite ${formatarMoeda(c.limite)}` : ""}</div>
      </div>
      <div class="linha-cartao-acoes">
        <button class="btn-excluir btn-editar" data-id="${c.id}">editar</button>
        <button class="btn-excluir" data-id="${c.id}">excluir</button>
      </div>
    `;
    linha.querySelector(".btn-editar").addEventListener("click", () => entrarModoEdicaoCartao(c));
    linha.querySelectorAll(".btn-excluir:not(.btn-editar)")[0].addEventListener("click", async () => {
      const temLancamentos = lancamentos.some((l) => l.cartaoId === c.id);
      if (temLancamentos) {
        alert("Esse cartão tem lançamentos vinculados. Exclua os lançamentos primeiro.");
        return;
      }
      if (confirm(`Excluir o cartão "${c.nome}"?`)) {
        await deleteDoc(doc(db, "households", householdId, "cards", c.id));
      }
    });
    lista.appendChild(linha);
  });
}

function preencherSelectCartoes() {
  const grupo = document.getElementById("grupo-cartao");
  const selecionadoAntes = grupo.querySelector("input:checked")?.value;
  grupo.innerHTML = cartoes
    .map(
      (c, i) =>
        `<label class="radio-pill"><input type="radio" name="cartao" value="${c.id}" ${
          c.id === selecionadoAntes ? "checked" : i === 0 && !selecionadoAntes ? "checked" : ""
        } /> ${escapeHtml(c.nome)}</label>`
    )
    .join("");
}

// ---------- LANÇAMENTOS ----------
const grupoPagamento = document.getElementById("grupo-pagamento");
const camposCredito = document.getElementById("campos-credito");
grupoPagamento.addEventListener("change", () => {
  const tipo = grupoPagamento.querySelector("input:checked").value;
  camposCredito.hidden = tipo !== "credito";
  atualizarPreviewParcelas();
});

const grupoOwner = document.getElementById("grupo-owner");
const inputOwnerNome = document.getElementById("lanc-owner-nome");

// Monta os "pills" de pessoa a partir de firebase-config.js, mais uma
// opção livre "Outra pessoa" para convidados/pontuais.
grupoOwner.innerHTML =
  pessoas
    .map(
      (nome, i) =>
        `<label class="radio-pill"><input type="radio" name="owner" value="${escapeHtml(nome)}" ${i === 0 ? "checked" : ""} /> ${escapeHtml(nome)}</label>`
    )
    .join("") +
  `<label class="radio-pill"><input type="radio" name="owner" value="outro" /> Outra pessoa</label>`;

grupoOwner.addEventListener("change", () => {
  const tipo = grupoOwner.querySelector("input:checked").value;
  inputOwnerNome.hidden = tipo !== "outro";
  inputOwnerNome.required = tipo === "outro";
});

const grupoCategoria = document.getElementById("grupo-categoria");
const inputCategoriaNome = document.getElementById("lanc-categoria-nome");

/** Lista de nomes de categoria em uso: do banco, ou a padrão do config se ainda não tiver nenhuma cadastrada. */
function nomesCategorias() {
  return categoriasDb.length > 0 ? categoriasDb.map((c) => c.nome) : categorias;
}

function renderizarPillsCategoria() {
  const selecionadaAntes = grupoCategoria.querySelector("input:checked")?.value;
  grupoCategoria.innerHTML =
    nomesCategorias()
      .map(
        (nome, i) =>
          `<label class="radio-pill"><input type="radio" name="categoria" value="${escapeHtml(nome)}" ${
            nome === selecionadaAntes ? "checked" : i === 0 && !selecionadaAntes ? "checked" : ""
          } /> ${escapeHtml(nome)}</label>`
      )
      .join("") + `<label class="radio-pill"><input type="radio" name="categoria" value="outra" /> Outra</label>`;
}
renderizarPillsCategoria();

grupoCategoria.addEventListener("change", () => {
  const tipo = grupoCategoria.querySelector("input:checked").value;
  inputCategoriaNome.hidden = tipo !== "outra";
  inputCategoriaNome.required = tipo === "outra";
});

// ---------- CATEGORIAS (cadastradas pelo usuário, sem precisar mexer no código) ----------
const formCategoria = document.getElementById("form-categoria");
formCategoria.addEventListener("submit", async (e) => {
  e.preventDefault();
  const input = document.getElementById("categoria-nome-novo");
  const nome = input.value.trim();
  if (!nome) return;
  if (nomesCategorias().some((n) => n.toLowerCase() === nome.toLowerCase())) {
    input.value = "";
    return;
  }
  await addDoc(collection(db, "households", householdId, "categorias"), { nome });
  input.value = "";
});

function renderizarListaCategorias() {
  const lista = document.getElementById("lista-categorias");
  const nomes = nomesCategorias();
  if (nomes.length === 0) {
    lista.innerHTML = '<p class="vazio">Nenhuma categoria cadastrada ainda.</p>';
    return;
  }
  lista.innerHTML = nomes
    .map((nome) => {
      const registro = categoriasDb.find((c) => c.nome === nome);
      const botaoExcluir = registro
        ? `<button class="tag-categoria-excluir" data-id="${registro.id}" title="Excluir categoria">✕</button>`
        : "";
      return `
        <div class="tag-categoria">
          <span class="tag-categoria-nome">${escapeHtml(nome)}</span>
          ${botaoExcluir}
        </div>`;
    })
    .join("");
  lista.querySelectorAll(".tag-categoria-excluir").forEach((btn) => {
    btn.addEventListener("click", async () => {
      await deleteDoc(doc(db, "households", householdId, "categorias", btn.dataset.id));
    });
  });
}

// Busca global (barra do topo): filtra a lista "Detalhamento do mês" pela descrição
let textoBusca = "";
document.getElementById("busca-global").addEventListener("input", (e) => {
  textoBusca = e.target.value.trim().toLowerCase();
  document.querySelector('.nav-item[data-view="resumo"]').click();
  renderizarLancamentos();
});

// Filtro de categoria na lista de lançamentos do mês
const filtroCategoria = document.getElementById("filtro-categoria");
filtroCategoria.addEventListener("change", () => {
  categoriaFiltro = filtroCategoria.value;
  renderizarLancamentos();
});

["lanc-data", "lanc-parcelas"].forEach((id) => {
  document.getElementById(id).addEventListener("input", atualizarPreviewParcelas);
  document.getElementById(id).addEventListener("change", atualizarPreviewParcelas);
});
document.getElementById("grupo-cartao").addEventListener("change", atualizarPreviewParcelas);

function atualizarPreviewParcelas() {
  const preview = document.getElementById("preview-parcelas");
  const tipo = grupoPagamento.querySelector("input:checked").value;
  if (tipo !== "credito") {
    preview.textContent = "";
    return;
  }
  const data = document.getElementById("lanc-data").value;
  const cartaoId = document.getElementById("grupo-cartao").querySelector("input:checked")?.value;
  const cartao = cartoes.find((c) => c.id === cartaoId);
  const parcelas = parseInt(document.getElementById("lanc-parcelas").value, 10) || 1;
  if (!data || !cartao) {
    preview.textContent = "";
    return;
  }
  const primeiraCompetencia = competenciaDaCompra(data, cartao.virada, cartao.vencimento);
  const lista = gerarCompetenciasParceladas(primeiraCompetencia, parcelas);
  if (parcelas === 1) {
    preview.textContent = `Vai para a fatura de ${nomeMesCompetencia(primeiraCompetencia)}.`;
  } else {
    preview.textContent = `De ${nomeMesCompetencia(lista[0])} até ${nomeMesCompetencia(lista[lista.length - 1])}.`;
  }
}

// ---------- CAMPO DE VALOR COM MÁSCARA DE DINHEIRO ----------
// O usuário só digita números (ex: "2000000") e o campo formata
// sozinho como "R$ 20.000,00" — sem depender de digitar ponto/vírgula
// no lugar certo, o que é bem mais confiável (principalmente no celular).
function formatarMascaraDinheiro(valorAtual) {
  let digitos = valorAtual.replace(/\D/g, "");
  digitos = digitos.replace(/^0+(?=\d)/, ""); // tira zeros à esquerda
  if (digitos === "") return "";
  while (digitos.length < 3) digitos = "0" + digitos; // garante ao menos "0,00"
  const reaisStr = digitos.slice(0, -2);
  const centavosStr = digitos.slice(-2);
  const reaisFormatado = reaisStr.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `${reaisFormatado},${centavosStr}`;
}

function aplicarMascaraDinheiro(inputEl) {
  inputEl.addEventListener("input", () => {
    inputEl.value = formatarMascaraDinheiro(inputEl.value);
  });
}

/**
 * Lê o valor numérico (em reais) de um campo com a máscara acima.
 * Retorna NaN se estiver vazio.
 */
function lerValorMascarado(inputEl) {
  const digitos = inputEl.value.replace(/\D/g, "");
  if (digitos === "") return NaN;
  return parseInt(digitos, 10) / 100;
}

const inputValor = document.getElementById("lanc-valor");
aplicarMascaraDinheiro(inputValor);

const formLancamento = document.getElementById("form-lancamento");
const lancErro = document.getElementById("lanc-erro");
const btnSalvarLancamento = document.getElementById("btn-salvar-lancamento");
const btnCancelarEdicaoLancamento = document.getElementById("btn-cancelar-edicao-lancamento");
let lancamentoEditandoId = null;

/**
 * Marca a pill certa num grupo (owner/categoria) a partir de um valor
 * salvo. Se o valor não bater com nenhuma pill fixa, cai em "outro(a)"
 * e mostra o campo de texto livre preenchido.
 */
function selecionarPill(grupoEl, valor, inputTextoEl) {
  const radios = grupoEl.querySelectorAll('input[type="radio"]');
  let achou = false;
  radios.forEach((r) => {
    r.checked = r.value === valor;
    if (r.value === valor) achou = true;
  });
  if (!achou) {
    const outro = [...radios].find((r) => r.value === "outro" || r.value === "outra");
    if (outro) outro.checked = true;
    if (inputTextoEl) {
      inputTextoEl.hidden = false;
      inputTextoEl.value = valor;
    }
  } else if (inputTextoEl) {
    inputTextoEl.hidden = true;
  }
}

function entrarModoEdicaoLancamento(l) {
  lancamentoEditandoId = l.id;

  document.getElementById("lanc-descricao").value = l.descricao;
  inputValor.value = formatarMascaraDinheiro(String(Math.round(l.valor * 100)));
  document.getElementById("lanc-data").value = l.dataCompra;
  selecionarPill(grupoOwner, l.owner, inputOwnerNome);
  selecionarPill(grupoCategoria, l.categoria || "Outros", inputCategoriaNome);

  grupoPagamento.querySelectorAll('input[type="radio"]').forEach((r) => {
    r.checked = r.value === l.pagamento;
  });
  camposCredito.hidden = l.pagamento !== "credito";

  const avisoParcela = document.getElementById("aviso-parcela-edicao");
  const linhaParcelas = document.getElementById("campo-parcelas-linha");
  if (l.pagamento === "credito") {
    document.getElementById("grupo-cartao").querySelectorAll('input[type="radio"]').forEach((r) => {
      r.checked = r.value === l.cartaoId;
    });
    document.getElementById("lanc-parcelas").value = l.parcelasTotal || 1;
    linhaParcelas.hidden = true;
    if (l.parcelasTotal > 1) {
      avisoParcela.hidden = false;
      avisoParcela.textContent = `Parcela ${l.parcelaAtual} de ${l.parcelasTotal} — o parcelamento não muda por aqui; para isso, exclua e lance de novo.`;
    } else {
      avisoParcela.hidden = true;
    }
  }

  document.getElementById("titulo-form-lancamento").textContent = "Editar lançamento";
  btnSalvarLancamento.textContent = "Salvar alterações";
  btnCancelarEdicaoLancamento.hidden = false;

  document.querySelector('.nav-item[data-view="lancamentos"]').click();
  document.getElementById("lanc-descricao").scrollIntoView({ behavior: "smooth", block: "center" });
}

function sairModoEdicaoLancamento() {
  lancamentoEditandoId = null;
  formLancamento.reset();
  camposCredito.hidden = false;
  inputOwnerNome.hidden = true;
  inputCategoriaNome.hidden = true;
  document.getElementById("preview-parcelas").textContent = "";
  document.getElementById("aviso-parcela-edicao").hidden = true;
  document.getElementById("campo-parcelas-linha").hidden = false;
  document.getElementById("titulo-form-lancamento").textContent = "Novo lançamento";
  btnSalvarLancamento.textContent = "Salvar lançamento";
  btnCancelarEdicaoLancamento.hidden = true;
}

btnCancelarEdicaoLancamento.addEventListener("click", () => {
  sairModoEdicaoLancamento();
  document.querySelector('.nav-item[data-view="resumo"]').click();
});

formLancamento.addEventListener("submit", async (e) => {
  e.preventDefault();
  lancErro.hidden = true;

  const descricao = document.getElementById("lanc-descricao").value.trim();
  const valorTotal = lerValorMascarado(document.getElementById("lanc-valor"));
  const dataCompra = document.getElementById("lanc-data").value;
  const tipoOwner = grupoOwner.querySelector("input:checked").value;
  const owner = tipoOwner === "outro" ? inputOwnerNome.value.trim() : tipoOwner;
  const tipoCategoria = grupoCategoria.querySelector("input:checked").value;
  const categoria = tipoCategoria === "outra" ? inputCategoriaNome.value.trim() : tipoCategoria;
  const pagamento = grupoPagamento.querySelector("input:checked").value;

  if (!descricao || !dataCompra) return;
  if (!valorTotal || isNaN(valorTotal) || valorTotal <= 0) {
    lancErro.textContent = "Digite um valor válido.";
    lancErro.hidden = false;
    return;
  }
  if (tipoCategoria === "outra" && !categoria) {
    lancErro.textContent = "Informe o nome da categoria.";
    lancErro.hidden = false;
    return;
  }
  if (tipoOwner === "outro" && !owner) {
    lancErro.textContent = "Informe o nome da pessoa.";
    lancErro.hidden = false;
    return;
  }

  // ---------- MODO EDIÇÃO: atualiza o lançamento existente em vez de criar um novo ----------
  if (lancamentoEditandoId) {
    const original = lancamentos.find((l) => l.id === lancamentoEditandoId);
    const dadosAtualizados = { descricao, valor: valorTotal, dataCompra, owner, categoria };

    if (pagamento === "debito") {
      dadosAtualizados.pagamento = "debito";
      dadosAtualizados.cartaoId = null;
      dadosAtualizados.competencia = dataCompra.slice(0, 7);
    } else {
      const cartaoId = document.getElementById("grupo-cartao").querySelector("input:checked")?.value;
      const cartao = cartoes.find((c) => c.id === cartaoId);
      if (!cartao) {
        lancErro.textContent = "Selecione um cartão.";
        lancErro.hidden = false;
        return;
      }
      const parcelaAtual = original?.parcelaAtual || 1;
      const parcelasTotal = original?.parcelasTotal || 1;
      const primeiraCompetencia = competenciaDaCompra(dataCompra, cartao.virada, cartao.vencimento);
      const listaCompetencias = gerarCompetenciasParceladas(primeiraCompetencia, parcelasTotal);
      dadosAtualizados.pagamento = "credito";
      dadosAtualizados.cartaoId = cartaoId;
      dadosAtualizados.competencia = listaCompetencias[parcelaAtual - 1];
    }

    await setDoc(doc(db, "households", householdId, "expenses", lancamentoEditandoId), dadosAtualizados, {
      merge: true,
    });
    sairModoEdicaoLancamento();
    document.querySelector('.nav-item[data-view="resumo"]').click();
    return;
  }

  if (pagamento === "debito") {
    await addDoc(collection(db, "households", householdId, "expenses"), {
      descricao,
      valor: valorTotal,
      dataCompra,
      owner,
      categoria,
      pagamento: "debito",
      cartaoId: null,
      competencia: dataCompra.slice(0, 7),
      parcelaAtual: 1,
      parcelasTotal: 1,
      groupId: null,
      criadoPorEmail: auth.currentUser.email,
    });
  } else {
    const cartaoId = document.getElementById("grupo-cartao").querySelector("input:checked")?.value;
    const cartao = cartoes.find((c) => c.id === cartaoId);
    if (!cartao) {
      lancErro.textContent = "Cadastre um cartão antes de lançar uma compra no crédito.";
      lancErro.hidden = false;
      return;
    }
    const parcelasTotal = parseInt(document.getElementById("lanc-parcelas").value, 10) || 1;
    const primeiraCompetencia = competenciaDaCompra(dataCompra, cartao.virada, cartao.vencimento);
    const competencias = gerarCompetenciasParceladas(primeiraCompetencia, parcelasTotal);
    const valorParcela = Math.round((valorTotal / parcelasTotal) * 100) / 100;
    const groupId = crypto.randomUUID();

    const batch = writeBatch(db);
    competencias.forEach((competencia, i) => {
      const ref = doc(collection(db, "households", householdId, "expenses"));
      batch.set(ref, {
        descricao,
        valor: valorParcela,
        dataCompra,
        owner,
        categoria,
        pagamento: "credito",
        cartaoId,
        competencia,
        parcelaAtual: i + 1,
        parcelasTotal,
        groupId,
        criadoPorEmail: auth.currentUser.email,
      });
    });
    await batch.commit();
  }

  formLancamento.reset();
  camposCredito.hidden = true;
  inputOwnerNome.hidden = true;
  inputCategoriaNome.hidden = true;
  document.getElementById("preview-parcelas").textContent = "";
});

function renderizarLancamentos() {
  const doMes = lancamentos.filter((l) => l.competencia === mesSelecionado);

  // Resumo por categoria (sempre com TODOS os lançamentos do mês, sem aplicar o filtro)
  const porCategoria = {};
  doMes.forEach((l) => {
    const cat = l.categoria || "Outros";
    porCategoria[cat] = (porCategoria[cat] || 0) + l.valor;
  });
  const resumoCategorias = document.getElementById("resumo-categorias");
  const categoriasDoMes = Object.keys(porCategoria).sort((a, b) => porCategoria[b] - porCategoria[a]);
  resumoCategorias.innerHTML = categoriasDoMes
    .map(
      (cat) => `
        <div class="tag-categoria">
          <span class="tag-categoria-nome">${escapeHtml(cat)}</span>
          <span class="tag-categoria-valor">${formatarMoeda(porCategoria[cat])}</span>
        </div>`
    )
    .join("");

  // Popula o filtro com as categorias que existem neste mês, preservando a seleção atual se possível
  const filtroCategoria = document.getElementById("filtro-categoria");
  const selecaoAtual = categoriaFiltro;
  filtroCategoria.innerHTML =
    `<option value="todas">Todas</option>` +
    categoriasDoMes.map((cat) => `<option value="${escapeHtml(cat)}">${escapeHtml(cat)}</option>`).join("");
  filtroCategoria.value = categoriasDoMes.includes(selecaoAtual) ? selecaoAtual : "todas";
  categoriaFiltro = filtroCategoria.value;

  // Lista filtrada
  const lista = document.getElementById("lista-lancamentos");
  const filtrados = doMes
    .filter((l) => categoriaFiltro === "todas" || (l.categoria || "Outros") === categoriaFiltro)
    .filter((l) => !textoBusca || `${l.descricao} ${l.owner} ${l.categoria || ""}`.toLowerCase().includes(textoBusca));

  if (filtrados.length === 0) {
    lista.innerHTML = '<p class="vazio">Nenhum lançamento neste mês.</p>';
    return;
  }
  lista.innerHTML = "";
  filtrados.forEach((l) => {
    const cartao = cartoes.find((c) => c.id === l.cartaoId);
    const meta = [];
    meta.push(new Date(l.dataCompra + "T12:00:00").toLocaleDateString("pt-BR"));
    meta.push(l.categoria || "Outros");
    meta.push(`de ${l.owner}`);
    if (l.criadoPorEmail) meta.push(`lançado por ${l.criadoPorEmail.split("@")[0]}`);
    if (l.pagamento === "credito") {
      meta.push(cartao ? cartao.nome : "cartão removido");
      if (l.parcelasTotal > 1) meta.push(`parcela ${l.parcelaAtual}/${l.parcelasTotal}`);
    }

    const linha = document.createElement("div");
    linha.className = "linha-lancamento";
    linha.innerHTML = `
      ${modoSelecao ? `<input type="checkbox" class="linha-lancamento-checkbox" data-id="${l.id}" ${selecionados.has(l.id) ? "checked" : ""} />` : ""}
      <div class="linha-lancamento-info">
        <span class="linha-lancamento-desc">${escapeHtml(l.descricao)}</span>
        <span class="linha-lancamento-meta">
          <span class="${l.pagamento === "credito" ? "tag-credito" : "tag-debito"}">${l.pagamento === "credito" ? "crédito" : "débito"}</span>
          · ${meta.join(" · ")}
        </span>
      </div>
      <span class="linha-lancamento-valor">${formatarMoeda(l.valor)}</span>
      <div class="linha-lancamento-acoes">
        <button class="btn-excluir btn-editar" data-id="${l.id}">editar</button>
        <button class="btn-excluir" data-id="${l.id}">excluir</button>
      </div>
    `;
    if (modoSelecao) {
      linha.querySelector(".linha-lancamento-checkbox").addEventListener("change", (e) => {
        if (e.target.checked) selecionados.add(l.id);
        else selecionados.delete(l.id);
        atualizarBotaoExcluirSelecionados();
      });
    }
    linha.querySelector(".btn-editar").addEventListener("click", () => entrarModoEdicaoLancamento(l));
    linha.querySelectorAll(".btn-excluir:not(.btn-editar)")[0].addEventListener("click", async () => {
      if (confirm("Excluir este lançamento?")) {
        await deleteDoc(doc(db, "households", householdId, "expenses", l.id));
      }
    });
    lista.appendChild(linha);
  });
}

// ---------- SELEÇÃO MÚLTIPLA (excluir vários lançamentos de uma vez) ----------
let modoSelecao = false;
let selecionados = new Set();

const btnModoSelecao = document.getElementById("btn-modo-selecao");
const btnExcluirSelecionados = document.getElementById("btn-excluir-selecionados");

btnModoSelecao.addEventListener("click", () => {
  modoSelecao = !modoSelecao;
  selecionados.clear();
  btnModoSelecao.textContent = modoSelecao ? "Cancelar seleção" : "Selecionar vários";
  btnExcluirSelecionados.hidden = !modoSelecao;
  atualizarBotaoExcluirSelecionados();
  renderizarLancamentos();
});

function atualizarBotaoExcluirSelecionados() {
  document.getElementById("qtd-selecionados").textContent = selecionados.size;
  btnExcluirSelecionados.disabled = selecionados.size === 0;
}

btnExcluirSelecionados.addEventListener("click", async () => {
  if (selecionados.size === 0) return;
  if (!confirm(`Excluir ${selecionados.size} lançamento(s) selecionado(s)?`)) return;
  const batch = writeBatch(db);
  selecionados.forEach((id) => {
    batch.delete(doc(db, "households", householdId, "expenses", id));
  });
  await batch.commit();
  selecionados.clear();
  modoSelecao = false;
  btnModoSelecao.textContent = "Selecionar vários";
  btnExcluirSelecionados.hidden = true;
});

// ---------- RESUMO ----------
document.getElementById("mes-anterior").addEventListener("click", () => irParaMes(-1));
document.getElementById("mes-proximo").addEventListener("click", () => irParaMes(1));
document.getElementById("mes-anterior-planilha").addEventListener("click", () => irParaMes(-1));
document.getElementById("mes-proximo-planilha").addEventListener("click", () => irParaMes(1));

const inputMesResumo = document.getElementById("mes-input-resumo");
const inputMesPlanilha = document.getElementById("mes-input-planilha");
inputMesResumo.value = mesSelecionado;
inputMesPlanilha.value = mesSelecionado;
inputMesResumo.addEventListener("change", (e) => {
  if (e.target.value) definirMes(e.target.value);
});
inputMesPlanilha.addEventListener("change", (e) => {
  if (e.target.value) definirMes(e.target.value);
});

function irParaMes(delta) {
  definirMes(deslocarMes(mesSelecionado, delta));
}

function definirMes(novoMes) {
  mesSelecionado = novoMes;
  inputMesResumo.value = mesSelecionado;
  inputMesPlanilha.value = mesSelecionado;
  renderizarResumo();
  renderizarLancamentos();
  renderizarPlanilha();
}

function deslocarMes(competencia, n) {
  const [ano, mes] = competencia.split("-").map(Number);
  const d = new Date(ano, mes - 1 + n, 1);
  return formatoAnoMes(d);
}

function renderizarResumo() {
  const label = nomeMesCompetencia(mesSelecionado);
  document.getElementById("mes-atual-label").textContent = label;
  document.getElementById("mes-atual-label-2").textContent = label;

  const doMes = lancamentos.filter((l) => l.competencia === mesSelecionado);
  const debitoMes = doMes.filter((l) => l.pagamento === "debito");
  const creditoMes = doMes.filter((l) => l.pagamento === "credito");

  const totalDebito = debitoMes.reduce((s, l) => s + l.valor, 0);
  const totalCredito = creditoMes.reduce((s, l) => s + l.valor, 0);

  document.getElementById("total-debito-valor").textContent = formatarMoeda(totalDebito);
  document.getElementById("total-credito-valor").textContent = formatarMoeda(totalCredito);
  document.getElementById("total-mes-valor").textContent = formatarMoeda(totalDebito + totalCredito);

  // Saldo do casal: salários informados na Planilha menos o que o casal gastou
  const salMes = salariosPorMes[mesSelecionado] || {};
  const totalSalarios = pessoas.reduce((s, p) => s + (salMes[p] || 0), 0);
  const gastoCasal = doMes.filter((l) => pessoas.includes(l.owner)).reduce((s, l) => s + l.valor, 0);
  const saldoEl = document.getElementById("saldo-casal-valor");
  if (totalSalarios > 0) {
    const saldo = totalSalarios - gastoCasal;
    saldoEl.textContent = formatarMoeda(saldo);
    saldoEl.className = "kpi-valor " + (saldo >= 0 ? "saldo-positivo" : "saldo-negativo");
    document.getElementById("saldo-casal-nota").textContent = `de ${formatarMoeda(totalSalarios)} em salários`;
  } else {
    saldoEl.textContent = "—";
    saldoEl.className = "kpi-valor";
    document.getElementById("saldo-casal-nota").textContent = "Informe os salários na Planilha.";
  }

  renderizarGraficos(doMes, totalDebito + totalCredito);

  // Faturas por cartão, no mês selecionado
  const listaFaturas = document.getElementById("lista-faturas-cartao");
  if (cartoes.length === 0) {
    listaFaturas.innerHTML = '<p class="vazio">Nenhum cartão cadastrado ainda.</p>';
  } else {
    listaFaturas.innerHTML = "";
    cartoes.forEach((c) => {
      const totalCartao = creditoMes
        .filter((l) => l.cartaoId === c.id)
        .reduce((s, l) => s + l.valor, 0);

      const chaveFatura = `${c.id}_${mesSelecionado}`;
      const faturaPaga = statusFaturas[chaveFatura] === true;

      const linha = document.createElement("div");
      linha.className = "linha-fatura";

      let limiteHtml = "";
      if (c.limite > 0) {
        const usado = limiteUsadoNoMes(c.id, mesSelecionado);
        const disponivel = c.limite - usado;
        const pct = Math.max(0, Math.min(100, (usado / c.limite) * 100));
        limiteHtml = `
          <div class="linha-fatura-limite">
            <span>Limite usado: ${formatarMoeda(usado)} de ${formatarMoeda(c.limite)}</span>
            <span class="${disponivel >= 0 ? "saldo-positivo" : "saldo-negativo"}">${formatarMoeda(disponivel)} disponível</span>
          </div>
          <div class="barra-limite"><div class="barra-limite-preenchida" style="width:${pct}%"></div></div>
        `;
      }

      linha.innerHTML = `
        <div class="linha-fatura-topo">
          <span class="linha-fatura-nome">${escapeHtml(c.nome)}</span>
          <span class="linha-fatura-valor">${formatarMoeda(totalCartao)}</span>
        </div>
        ${limiteHtml}
        <button class="btn-toggle-pago ${faturaPaga ? "btn-toggle-pago--ativo" : ""}" data-chave="${chaveFatura}">
          ${faturaPaga ? "✓ Fatura paga" : "Marcar fatura como paga"}
        </button>
      `;
      linha.querySelector(".btn-toggle-pago").addEventListener("click", async () => {
        await setDoc(doc(db, "households", householdId, "faturas_status", chaveFatura), { pago: !faturaPaga });
      });
      listaFaturas.appendChild(linha);
    });
  }

  // Quem deve o quê — só "outras pessoas" (terceiros/convidados), acumulado
  // desde sempre, porque essa dívida não tem "mês" — some quando a pessoa
  // paga de volta. Rosi/Julio (o casal) ficam de fora daqui: o saldo deles
  // mês a mês já é tratado na tela Planilha, contra o salário.
  const porOwner = {};
  lancamentos
    .filter((l) => !pessoas.includes(l.owner))
    .forEach((l) => {
      porOwner[l.owner] = (porOwner[l.owner] || 0) + l.valor;
    });
  // Desconta o que já foi pago de volta
  liquidacoes.forEach((p) => {
    porOwner[p.pessoa] = (porOwner[p.pessoa] || 0) - p.valor;
  });

  const listaDevedores = document.getElementById("lista-devedores");
  const chaves = Object.keys(porOwner).filter((chave) => porOwner[chave] > 0.01);
  if (chaves.length === 0) {
    listaDevedores.innerHTML = '<p class="vazio">Nenhuma compra de outra pessoa registrada.</p>';
  } else {
    listaDevedores.innerHTML = "";
    chaves
      .sort((a, b) => porOwner[b] - porOwner[a])
      .forEach((chave) => {
        const linha = document.createElement("div");
        linha.className = "linha-devedor";
        linha.innerHTML = `
          <span class="linha-devedor-nome">${escapeHtml(chave)}</span>
          <span class="linha-devedor-valor">${formatarMoeda(porOwner[chave])}</span>
          <button class="btn-link" data-pessoa="${escapeHtml(chave)}" data-valor="${porOwner[chave]}">marcar como pago</button>
        `;
        linha.querySelector("button").addEventListener("click", async () => {
          if (confirm(`Confirmar que ${chave} pagou ${formatarMoeda(porOwner[chave])} de volta?`)) {
            await addDoc(collection(db, "households", householdId, "liquidacoes"), {
              pessoa: chave,
              valor: porOwner[chave],
              data: formatoAnoMes(new Date()) + "-" + String(new Date().getDate()).padStart(2, "0"),
              criadoPorEmail: auth.currentUser.email,
            });
          }
        });
        listaDevedores.appendChild(linha);
      });
  }

  const totalGeral = Object.values(porOwner).reduce((s, v) => s + Math.max(0, v), 0);
  document.getElementById("total-geral-valor").textContent = formatarMoeda(totalGeral);
}

// ---------- GRÁFICOS DO RESUMO ----------
const CORES_GRAFICO = ["#9ccdf5", "#5b8fb9", "#7fd1b0", "#d6c28a", "#b9a0dd", "#6e7f90"];

function renderizarGraficos(doMes, total) {
  // Rosca: gastos por categoria no mês (top 5 + "Outras")
  const porCat = {};
  doMes.forEach((l) => {
    const c = l.categoria || "Outros";
    porCat[c] = (porCat[c] || 0) + l.valor;
  });
  let itens = Object.entries(porCat).sort((a, b) => b[1] - a[1]);
  if (itens.length > 6) {
    const resto = itens.slice(5).reduce((s, [, v]) => s + v, 0);
    itens = [...itens.slice(0, 5), ["Outras", resto]];
  }

  const donut = document.getElementById("donut-categorias");
  if (total <= 0) {
    donut.innerHTML = '<p class="vazio">Sem gastos neste mês ainda.</p>';
  } else {
    const R = 54;
    const C = 2 * Math.PI * R;
    let acumulado = 0;
    const arcos = itens
      .map(([, v], i) => {
        const frac = v / total;
        const arco = `<circle cx="70" cy="70" r="${R}" stroke="${CORES_GRAFICO[i]}" stroke-dasharray="${Math.max(frac * C - 2, 0.1)} ${C}" stroke-dashoffset="${-acumulado * C}" transform="rotate(-90 70 70)"/>`;
        acumulado += frac;
        return arco;
      })
      .join("");
    const legenda = itens
      .map(
        ([nome, v], i) => `
        <li><span class="donut-ponto" style="background:${CORES_GRAFICO[i]}"></span>
          <span>${escapeHtml(nome)}<small>${Math.round((v / total) * 100)}%</small></span>
          <b>${formatarMoeda(v)}</b></li>`
      )
      .join("");
    donut.innerHTML = `
      <svg viewBox="0 0 140 140" class="donut-svg" role="img" aria-label="Gastos por categoria">
        <circle cx="70" cy="70" r="${R}" stroke="rgba(255,255,255,.07)"/>
        ${arcos}
        <text x="70" y="66" font-size="9" style="fill:#8fa2b3">Total</text>
        <text x="70" y="82" font-size="12" font-weight="600">${formatarMoeda(total)}</text>
      </svg>
      <ul class="donut-legenda">${legenda}</ul>`;
  }

  // Barras: total lançado por mês (2 meses atrás até 9 à frente)
  const meses = [];
  for (let i = -2; i <= 9; i++) meses.push(deslocarMes(mesSelecionado, i));
  const totais = meses.map((m) => lancamentos.filter((l) => l.competencia === m).reduce((s, l) => s + l.valor, 0));
  const maior = Math.max(...totais, 1);
  const grafico = document.getElementById("grafico-meses");
  grafico.innerHTML = meses
    .map((m, i) => {
      const [ano, mes] = m.split("-").map(Number);
      const rotulo = new Date(ano, mes - 1, 1).toLocaleDateString("pt-BR", { month: "short" }).replace(".", "");
      const altura = totais[i] > 0 ? Math.max((totais[i] / maior) * 100, 4) : 0;
      return `
        <button class="barra-mes ${m === mesSelecionado ? "barra-mes--atual" : ""}" data-mes="${m}" title="${nomeMesCompetencia(m)}: ${formatarMoeda(totais[i])}">
          <span class="barra-mes-trilho"><span class="barra-mes-preenchida" style="height:${altura}%"></span></span>
          ${rotulo}
        </button>`;
    })
    .join("");
  grafico.querySelectorAll(".barra-mes").forEach((b) => b.addEventListener("click", () => definirMes(b.dataset.mes)));
}

// ---------- PLANILHA (colunas por pessoa: gasto x salário) ----------
function renderizarPlanilha() {
  document.getElementById("mes-atual-label-planilha").textContent = nomeMesCompetencia(mesSelecionado);

  const valoresSalario = salariosPorMes[mesSelecionado] || {};
  const doMes = lancamentos.filter((l) => l.competencia === mesSelecionado);

  const container = document.getElementById("colunas-planilha");
  container.innerHTML = "";
  let saldoGeral = 0;

  pessoas.forEach((pessoa) => {
    const gastosPessoa = doMes.filter((l) => l.owner === pessoa);
    const totalGasto = gastosPessoa.reduce((s, l) => s + l.valor, 0);
    const salario = valoresSalario[pessoa] || 0;
    const saldo = salario - totalGasto;
    saldoGeral += saldo;

    const valorInicial =
      salario > 0 ? formatarMascaraDinheiro(String(Math.round(salario * 100))) : "";

    const linhasHtml =
      gastosPessoa.length === 0
        ? '<p class="vazio">Nenhum gasto neste mês.</p>'
        : gastosPessoa
            .map(
              (l) => `
          <div class="coluna-pessoa-linha">
            <span class="coluna-pessoa-linha-desc">${escapeHtml(l.descricao)}</span>
            <span class="coluna-pessoa-linha-valor">${formatarMoeda(l.valor)}</span>
          </div>`
            )
            .join("");

    const coluna = document.createElement("div");
    coluna.className = "coluna-pessoa";
    coluna.innerHTML = `
      <h3 class="coluna-pessoa-nome">${escapeHtml(pessoa)}</h3>
      <label>
        Salário do mês
        <input type="text" class="input-salario" inputmode="numeric" placeholder="R$ 0,00" value="${valorInicial}" />
      </label>
      <div class="coluna-pessoa-lista">${linhasHtml}</div>
      <div class="coluna-pessoa-subtotal">
        <span>Total gasto</span>
        <span>${formatarMoeda(totalGasto)}</span>
      </div>
      <div class="coluna-pessoa-saldo">
        <span>Saldo</span>
        <strong class="${saldo >= 0 ? "saldo-positivo" : "saldo-negativo"}">${formatarMoeda(saldo)}</strong>
      </div>
    `;

    const inputSalario = coluna.querySelector(".input-salario");
    aplicarMascaraDinheiro(inputSalario);
    inputSalario.addEventListener("change", async () => {
      const novoValor = lerValorMascarado(inputSalario);
      const valorFinal = isNaN(novoValor) ? 0 : novoValor;
      const atualizados = { ...(salariosPorMes[mesSelecionado] || {}), [pessoa]: valorFinal };
      await setDoc(
        doc(db, "households", householdId, "salarios", mesSelecionado),
        { valores: atualizados },
        { merge: true }
      );
    });

    container.appendChild(coluna);
  });

  // Pessoas "extras": quem apareceu em "Outra pessoa" nos lançamentos deste
  // mês, mas não está na lista fixa de pessoas do casal. Ganham uma coluna
  // simples (só os gastos, sem salário/saldo) — e só aparecem se tiverem
  // algum lançamento no mês.
  const nomesExtras = [...new Set(doMes.map((l) => l.owner).filter((o) => !pessoas.includes(o)))];

  nomesExtras.forEach((nome) => {
    const gastosPessoa = doMes.filter((l) => l.owner === nome);
    const totalGasto = gastosPessoa.reduce((s, l) => s + l.valor, 0);

    const linhasHtml = gastosPessoa
      .map(
        (l) => `
          <div class="coluna-pessoa-linha">
            <span class="coluna-pessoa-linha-desc">${escapeHtml(l.descricao)}</span>
            <span class="coluna-pessoa-linha-valor">${formatarMoeda(l.valor)}</span>
          </div>`
      )
      .join("");

    const coluna = document.createElement("div");
    coluna.className = "coluna-pessoa coluna-pessoa--extra";
    coluna.innerHTML = `
      <h3 class="coluna-pessoa-nome">${escapeHtml(nome)}</h3>
      <p class="coluna-pessoa-extra-tag">Outra pessoa</p>
      <div class="coluna-pessoa-lista">${linhasHtml}</div>
      <div class="coluna-pessoa-subtotal">
        <span>Total gasto</span>
        <span>${formatarMoeda(totalGasto)}</span>
      </div>
    `;
    container.appendChild(coluna);
  });

  const saldoGeralEl = document.getElementById("saldo-geral-planilha");
  saldoGeralEl.textContent = formatarMoeda(saldoGeral);
  saldoGeralEl.className = saldoGeral >= 0 ? "saldo-positivo" : "saldo-negativo";
}

function escapeHtml(str) {
  const div = document.createElement("div");
  div.textContent = str;
  return div.innerHTML;
}
