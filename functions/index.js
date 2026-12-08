"use strict";
// API da loja Mari Presentes: /api/frete, /api/pedido, /api/mp/webhook e /api/app/* (app de gestão).
const { onRequest } = require("firebase-functions/v2/https");
const { defineSecret } = require("firebase-functions/params");
const logger = require("firebase-functions/logger");
const admin = require("firebase-admin");
const crypto = require("crypto");
const L = require("./logica");

admin.initializeApp();
const db = admin.firestore();

const MP_ACCESS_TOKEN = defineSecret("MP_ACCESS_TOKEN");
const MELHOR_ENVIO_TOKEN = defineSecret("MELHOR_ENVIO_TOKEN");
const APP_KEY = defineSecret("APP_KEY");

const PROJETO = process.env.GCLOUD_PROJECT || (JSON.parse(process.env.FIREBASE_CONFIG || "{}").projectId) || "";
const SITE = (process.env.SITE_URL || `https://${PROJETO}.web.app`).replace(/\/$/, "");
const ORIGENS = new Set([SITE, `https://${PROJETO}.web.app`, `https://${PROJETO}.firebaseapp.com`, ...(process.env.ORIGENS_EXTRA || "").split(",").filter(Boolean)]);

// ---------- dados públicos da própria loja (catálogo e configurações), com cache curto ----------
const cache = {};
async function publico(arquivo) {
  const c = cache[arquivo];
  if (c && Date.now() - c.em < 120000) return c.dados;
  const r = await fetch(`${SITE}/${arquivo}?t=${Date.now()}`);
  if (!r.ok) throw new Error(`Não foi possível ler ${arquivo}: ${r.status}`);
  const dados = await r.json();
  cache[arquivo] = { em: Date.now(), dados };
  return dados;
}

// ---------- serviços externos ----------
async function viaCep(cep) {
  const c = L.soDigitos(cep);
  if (c.length !== 8) throw L.erro("CEP inválido.");
  const r = await fetch(`https://viacep.com.br/ws/${c}/json/`);
  const j = r.ok ? await r.json() : { erro: true };
  if (j.erro) throw L.erro("CEP não encontrado. Confira os números.");
  return j;
}

async function cotarCorreios(config, cep, itens) {
  const token = (MELHOR_ENVIO_TOKEN.value() || "").trim();
  if (!config.correios || !config.correios.ativo || !token || token.toLowerCase() === "nenhum") return [];
  try {
    const r = await fetch("https://www.melhorenvio.com.br/api/v2/me/shipment/calculate", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json", "Content-Type": "application/json", "User-Agent": `Mari Presentes (${config.emailContato || "contato"})` },
      body: JSON.stringify({ from: { postal_code: L.soDigitos(config.cepOrigem) }, to: { postal_code: L.soDigitos(cep) }, package: L.pacote(config, itens), options: { receipt: false, own_hand: false }, services: config.correios.servicos || "1,2" }),
    });
    if (!r.ok) { logger.warn("Melhor Envio respondeu", r.status, await r.text()); return []; }
    return L.lerCotacaoMelhorEnvio(await r.json());
  } catch (e) { logger.warn("Falha na cotação dos Correios", e); return []; }
}

async function mp(caminho, opcoes = {}) {
  const r = await fetch(`https://api.mercadopago.com${caminho}`, {
    ...opcoes,
    headers: { Authorization: `Bearer ${MP_ACCESS_TOKEN.value()}`, "Content-Type": "application/json", ...(opcoes.headers || {}) },
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { logger.error("Mercado Pago", caminho, r.status, j); throw L.erro("O Mercado Pago não respondeu agora. Tente de novo em instantes.", 502); }
  return j;
}

// Checkout Pro pela API de Orders: cria a order e devolve o link de pagamento (checkout_url).
async function criarPagamento(id, p, origem) {
  const volta = `${origem}/pedido?id=${id}&t=${p.token}`;
  const o = await mp("/v1/orders", {
    method: "POST",
    headers: { "X-Idempotency-Key": crypto.randomUUID() },
    body: JSON.stringify(L.corpoOrder(id, p, volta)),
  });
  if (!o.checkout_url) { logger.error("Order sem checkout_url", o); throw L.erro("O Mercado Pago não respondeu agora. Tente de novo em instantes.", 502); }
  return { mpOrder: String(o.id), link: o.checkout_url };
}

// ---------- pedidos ----------
const agora = () => new Date().toISOString();
const tokenOk = (a, b) => { const x = Buffer.from(String(a || "")), y = Buffer.from(String(b || "")); return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y); };

function vistaPublica(id, p) {
  return {
    id, numero: p.numero, criadoEm: p.criadoEm,
    cliente: { nome: p.cliente.nome.split(" ")[0] },
    itens: p.itens.map((i) => ({ t: i.t, variacao: i.variacao, obs: i.obs, q: i.q, unitCent: i.unitCent, subtotalCent: i.subtotalCent, foto: i.foto })),
    entrega: { id: p.entrega.id, nome: p.entrega.nome, prazo: p.entrega.prazo, endereco: p.entrega.endereco ? { bairro: p.entrega.endereco.bairro, cidade: p.entrega.endereco.cidade, uf: p.entrega.endereco.uf } : null, rastreio: p.entrega.rastreio || "" },
    subtotalCent: p.subtotalCent, freteCent: p.freteCent, totalCent: p.totalCent,
    pagamento: { status: p.pagamento.status, metodo: p.pagamento.metodo || "" },
    producao: { status: p.producao.status },
    prazoProducao: p.prazoProducao || "",
  };
}

async function proximoNumero() {
  const ref = db.doc("contadores/pedidos");
  return db.runTransaction(async (t) => {
    const s = await t.get(ref);
    const n = (s.exists ? s.data().n : 1000) + 1;
    t.set(ref, { n });
    return n;
  });
}

// Lê a order no Mercado Pago e atualiza o pedido. Nunca rebaixa um pedido pago, exceto por reembolso da mesma order.
// `esperado`: id do nosso pedido, quando conhecido (volta do cliente), para não aceitar order de outro pedido.
async function aplicarPagamento(orderId, esperado) {
  if (!/^[A-Za-z0-9_-]{5,64}$/.test(String(orderId || ""))) return null;
  const o = await mp(`/v1/orders/${encodeURIComponent(orderId)}`);
  const id = String(o.external_reference || "");
  if (!id || (esperado && id !== esperado) || !/^[A-Za-z0-9]{10,40}$/.test(id)) return null;
  const ref = db.collection("pedidos").doc(id);
  await db.runTransaction(async (t) => {
    const s = await t.get(ref);
    if (!s.exists) return;
    const p = s.data(), atual = p.pagamento.status;
    if (String(o.currency || "BRL") !== "BRL") { logger.error("Order em outra moeda", id, o.id); return; }
    const novo = L.statusOrder(o, p.totalCent);
    if (!novo) return;
    if (atual === "pago" && !(novo === "reembolsado" && String(p.pagamento.mpOrder) === String(o.id))) return;
    if (atual === "reembolsado") return;
    // uma order antiga (tentativa abandonada) não muda o status de uma tentativa mais nova, a não ser para "pago"
    if (novo !== "pago" && p.pagamento.mpOrder && String(p.pagamento.mpOrder) !== String(o.id)) return;
    const upd = { "pagamento.status": novo, "pagamento.mpOrder": String(o.id), "pagamento.metodo": L.metodoOrder(o), "pagamento.atualizadoEm": agora(), atualizadoEm: agora() };
    if (novo === "pago" && atual !== "pago") { upd["pagamento.pagoEm"] = agora(); upd["producao.historico"] = admin.firestore.FieldValue.arrayUnion({ status: "novo", em: agora() }); }
    t.update(ref, upd);
  });
  return id;
}

// ---------- rotas ----------
async function rotaFrete(req) {
  const [config, catalogo] = await Promise.all([publico("config.json"), publico("catalogo.json")]);
  const itens = L.montarItens(req.body.itens, catalogo);
  const end = await viaCep(req.body.cep);
  const correios = await cotarCorreios(config, end.cep, itens);
  return { endereco: { cep: end.cep, logradouro: end.logradouro, bairro: end.bairro, cidade: end.localidade, uf: end.uf }, opcoes: L.opcoesEntrega(config, end.cep, end.uf, correios) };
}

async function rotaCriarPedido(req) {
  const b = req.body || {};
  const origem = ORIGENS.has(b.origem) ? b.origem : SITE;
  const [config, catalogo] = await Promise.all([publico("config.json"), publico("catalogo.json")]);
  const itens = L.montarItens(b.itens, catalogo);
  const cliente = L.validarCliente(b.cliente);
  const sub = L.subtotalCent(itens);
  if (sub < L.centavos(config.pedidoMinimo || 0)) throw L.erro(`O pedido mínimo é de R$ ${Number(config.pedidoMinimo).toFixed(2).replace(".", ",")}.`);
  const e = b.entrega || {};
  const vc = await viaCep(e.cep);
  const precisaCorreios = String(e.opcao || "").startsWith("me_");
  const opcoes = L.opcoesEntrega(config, vc.cep, vc.uf, precisaCorreios ? await cotarCorreios(config, vc.cep, itens) : []);
  const op = opcoes.find((o) => o.id === e.opcao);
  if (!op) throw L.erro("Escolha uma forma de entrega.", 409);
  const entrega = { id: op.id, nome: op.nome, prazo: op.prazo, valorCent: op.valorCent, endereco: op.endereco ? L.validarEndereco(e, vc) : null, cep: L.soDigitos(vc.cep) };

  const numero = await proximoNumero();
  const ref = db.collection("pedidos").doc();
  const pedido = {
    numero, token: crypto.randomBytes(18).toString("hex"), criadoEm: agora(), atualizadoEm: agora(),
    cliente, itens, entrega, subtotalCent: sub, freteCent: op.valorCent, totalCent: sub + op.valorCent,
    prazoProducao: config.prazoProducao || "",
    pagamento: { status: "aguardando", metodo: "" },
    producao: { status: "novo", historico: [] },
    importadoApp: false,
  };
  await ref.set(pedido);
  const pg = await criarPagamento(ref.id, pedido, origem);
  await ref.update({ "pagamento.mpOrder": pg.mpOrder, "pagamento.link": pg.link });
  return { id: ref.id, t: pedido.token, numero, pagarUrl: pg.link };
}

async function lerPedidoPublico(id, t) {
  if (!/^[A-Za-z0-9]{10,40}$/.test(String(id || ""))) throw L.erro("Pedido não encontrado.", 404);
  const s = await db.collection("pedidos").doc(id).get();
  if (!s.exists || !tokenOk(s.data().token, t)) throw L.erro("Pedido não encontrado.", 404);
  return s;
}

async function rotaVerPedido(req) {
  const { id, t } = req.query;
  let s = await lerPedidoPublico(id, t);
  // Enquanto aguarda o pagamento, confere a order direto no Mercado Pago (no máximo a cada 15 s),
  // sem depender só do aviso automático.
  const pg = s.data().pagamento;
  const ultima = Date.parse(pg.verificadoEm || 0) || 0;
  if (pg.status === "aguardando" && pg.mpOrder && Date.now() - ultima > 15000) {
    try {
      await s.ref.update({ "pagamento.verificadoEm": agora() });
      await aplicarPagamento(pg.mpOrder, s.id);
      s = await s.ref.get();
    } catch (e) { logger.warn("Conferência da order falhou", e); }
  }
  return vistaPublica(s.id, s.data());
}

async function rotaPagarDeNovo(req) {
  const b = req.body || {};
  const s = await lerPedidoPublico(b.id, b.t);
  const p = s.data();
  if (p.pagamento.status === "pago") throw L.erro("Este pedido já está pago.", 409);
  if (p.pagamento.status === "reembolsado" || p.producao.status === "cancelado") throw L.erro("Este pedido foi cancelado.", 409);
  const pg = await criarPagamento(s.id, p, ORIGENS.has(b.origem) ? b.origem : SITE);
  await s.ref.update({ "pagamento.mpOrder": pg.mpOrder, "pagamento.link": pg.link, "pagamento.status": "aguardando", atualizadoEm: agora() });
  return { pagarUrl: pg.link };
}

async function rotaWebhook(req) {
  // Aviso do Mercado Pago (evento "Order"): ?data.id=ORD...&type=order. A order é sempre lida de novo na API.
  const tipo = req.query.type || req.query.topic || (req.body && req.body.type);
  const oid = req.query["data.id"] || (req.body && req.body.data && req.body.data.id);
  if (tipo === "order" && oid) await aplicarPagamento(String(oid));
  return { ok: true };
}

// ---------- API do app de gestão de pedidos (chave em X-App-Key) ----------
const PRODUCAO = ["novo", "em_producao", "pronto", "enviado", "entregue", "cancelado"];
function exigirApp(req) {
  if (!tokenOk(req.get("x-app-key"), (APP_KEY.value() || "").trim())) throw L.erro("Chave do app inválida.", 401);
}

async function rotaAppListar(req) {
  exigirApp(req);
  const desde = String(req.query.desde || "2000-01-01T00:00:00.000Z");
  const snap = await db.collection("pedidos").where("atualizadoEm", ">", desde).orderBy("atualizadoEm").limit(300).get();
  const todos = req.query.todos === "1";
  const pedidos = snap.docs.map((d) => ({ id: d.id, ...d.data(), token: undefined }))
    .filter((p) => todos || ["pago", "reembolsado"].includes(p.pagamento.status));
  return { pedidos, ate: snap.docs.length ? snap.docs[snap.docs.length - 1].data().atualizadoEm : desde };
}

async function rotaAppAtualizar(req, id) {
  exigirApp(req);
  const b = req.body || {};
  const ref = db.collection("pedidos").doc(id);
  const s = await ref.get();
  if (!s.exists) throw L.erro("Pedido não encontrado.", 404);
  const upd = { atualizadoEm: agora() };
  if (b.importado === true) upd.importadoApp = true;
  if (b.producao) {
    if (!PRODUCAO.includes(b.producao)) throw L.erro("Status de produção inválido.");
    if (b.producao !== s.data().producao.status) {
      upd["producao.status"] = b.producao;
      upd["producao.historico"] = admin.firestore.FieldValue.arrayUnion({ status: b.producao, em: agora() });
    }
  }
  if (typeof b.rastreio === "string") upd["entrega.rastreio"] = L.texto(b.rastreio, 60);
  await ref.update(upd);
  return { ok: true };
}

// ---------- roteador ----------
exports.api = onRequest(
  { region: "southamerica-east1", secrets: [MP_ACCESS_TOKEN, MELHOR_ENVIO_TOKEN, APP_KEY], memory: "256MiB", maxInstances: 10, timeoutSeconds: 30 },
  async (req, res) => {
    const caminho = req.path.replace(/^\/api/, "").replace(/\/$/, "") || "/";
    const app = caminho.startsWith("/app/");
    if (app) {
      res.set("Access-Control-Allow-Origin", "*");
      res.set("Access-Control-Allow-Headers", "Content-Type, X-App-Key");
      res.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
      if (req.method === "OPTIONS") return res.status(204).send("");
    }
    res.set("Cache-Control", "no-store");
    try {
      let out;
      const m = caminho.match(/^\/app\/pedidos\/([A-Za-z0-9]{10,40})$/);
      if (req.method === "POST" && caminho === "/frete") out = await rotaFrete(req);
      else if (req.method === "POST" && caminho === "/pedido") out = await rotaCriarPedido(req);
      else if (req.method === "GET" && caminho === "/pedido") out = await rotaVerPedido(req);
      else if (req.method === "POST" && caminho === "/pedido/pagar") out = await rotaPagarDeNovo(req);
      else if (caminho === "/mp/webhook") out = await rotaWebhook(req);
      else if (req.method === "GET" && caminho === "/app/pedidos") out = await rotaAppListar(req);
      else if (req.method === "POST" && m) out = await rotaAppAtualizar(req, m[1]);
      else return res.status(404).json({ erro: "Rota não encontrada." });
      res.json(out);
    } catch (e) {
      if (!e.publico) logger.error(caminho, e);
      // O Mercado Pago repete o aviso se receber erro; respondemos 200 para avisos já tratados ou inválidos.
      if (caminho === "/mp/webhook") return res.status(e.publico ? 200 : 500).json({ ok: false });
      res.status(e.status || 500).json({ erro: e.publico ? e.message : "Algo deu errado do nosso lado. Tente de novo em instantes." });
    }
  }
);
