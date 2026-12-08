"use strict";
// Regras da loja sem dependência de Firebase: preços, itens, frete. Testáveis em separado.

const centavos = (v) => Math.round(Number(v) * 100);
const soDigitos = (s) => String(s || "").replace(/\D/g, "");
const texto = (s, max) => String(s == null ? "" : s).replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max);

// Índice id -> produto a partir do catalogo.json
function indexar(catalogo) {
  const m = new Map();
  for (const c of catalogo.cats || []) for (const p of c.prods || []) m.set(p.id, p);
  return m;
}

// Um produto pode ir ao carrinho quando tem preço fixo, ou quando "a partir de" vem com variações.
function vendavel(p) {
  if (!p) return false;
  if (p.vars && p.vars.length) return p.vars.some((v) => Number(v.p) > 0);
  return !p.de && Number(p.preco) > 0;
}

// Confere o carrinho enviado pelo navegador contra o catálogo. O preço sempre vem do catálogo.
function montarItens(carrinho, catalogo) {
  if (!Array.isArray(carrinho) || !carrinho.length) throw erro("Seu carrinho está vazio.");
  if (carrinho.length > 50) throw erro("Carrinho com itens demais.");
  const idx = indexar(catalogo);
  const itens = [];
  for (const it of carrinho) {
    const p = idx.get(String(it && it.id));
    if (!p || !vendavel(p)) throw erro("Um produto do carrinho não está mais disponível. Atualize a página e confira o carrinho.", 409);
    const q = Math.floor(Number(it.q));
    if (!(q >= 1 && q <= 99)) throw erro("Quantidade inválida.");
    let preco = Number(p.preco), variacao = "";
    if (p.vars && p.vars.length) {
      const v = p.vars[Number(it.v)];
      if (!v || !(Number(v.p) > 0)) throw erro(`Escolha uma opção válida para ${p.t}.`, 409);
      preco = Number(v.p); variacao = String(v.n);
    }
    const unit = centavos(preco);
    itens.push({
      id: p.id, cod: p.cod || "", t: p.t, variacao, foto: p.foto || "",
      obs: texto(it.obs, 300), q, unitCent: unit, subtotalCent: unit * q,
    });
  }
  return itens;
}

const subtotalCent = (itens) => itens.reduce((s, i) => s + i.subtotalCent, 0);
const qtdTotal = (itens) => itens.reduce((s, i) => s + i.q, 0);

// Opções de entrega para um CEP/UF. `correios` é a cotação já obtida (ou []).
function opcoesEntrega(config, cep, uf, correios) {
  const c = soDigitos(cep), op = [];
  const r = config.retirada;
  if (r && r.ativo) op.push({ id: "retirada", nome: r.nome || "Retirada", detalhe: r.detalhe || "", prazo: "", valorCent: centavos(r.valor || 0), endereco: false });
  const m = config.motoboy;
  if (m && m.ativo && c.length === 8) {
    const f = (m.faixas || []).find((x) => c >= soDigitos(x.de) && c <= soDigitos(x.ate));
    if (f) op.push({ id: "motoboy", nome: `${m.nome || "Motoboy"} – ${f.nome}`, detalhe: m.detalhe || "", prazo: m.prazo || "", valorCent: centavos(f.valor), endereco: true });
  }
  const ff = config.freteFixo;
  if (ff && ff.ativo && uf) {
    const reg = (ff.regioes || []).find((x) => (x.ufs || []).includes(String(uf).toUpperCase()));
    if (reg) op.push({ id: "fixo", nome: `${ff.nome || "Frete fixo"} – ${reg.nome}`, detalhe: "Envio pelos Correios.", prazo: reg.prazo || "", valorCent: centavos(reg.valor), endereco: true });
  }
  for (const s of correios || []) op.push(s);
  return op;
}

// Pacote para a cotação dos Correios
function pacote(config, itens) {
  const e = (config.correios && config.correios.embalagem) || {};
  const peso = Number(e.pesoBaseKg || 0.1) + Number(e.pesoPorItemKg || 0.08) * qtdTotal(itens);
  return { height: Number(e.alturaCm || 10), width: Number(e.larguraCm || 15), length: Number(e.comprimentoCm || 20), weight: Math.round(peso * 1000) / 1000 };
}

// Converte a resposta do Melhor Envio em opções de entrega
function lerCotacaoMelhorEnvio(lista) {
  const out = [];
  for (const s of Array.isArray(lista) ? lista : []) {
    if (!s || s.error) continue;
    const preco = Number(s.custom_price || s.price);
    if (!(preco > 0)) continue;
    const dias = Number(s.custom_delivery_time || s.delivery_time) || 0;
    const empresa = s.company && s.company.name ? s.company.name : "Correios";
    out.push({ id: `me_${s.id}`, nome: `${empresa} ${s.name}`, detalhe: "Envio com rastreio.", prazo: dias ? `${dias} dias úteis após ficar pronto` : "", valorCent: centavos(preco), endereco: true });
  }
  return out;
}

// Dados do cliente e do endereço
function validarCliente(c) {
  c = c || {};
  const nome = texto(c.nome, 80), email = texto(c.email, 120).toLowerCase(), tel = soDigitos(c.tel).slice(0, 13);
  if (nome.length < 3 || !/\s/.test(nome)) throw erro("Informe seu nome e sobrenome.");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) throw erro("Informe um e-mail válido.");
  if (tel.length < 10 || tel.length > 11) throw erro("Informe um WhatsApp com DDD.");
  return { nome, email, tel };
}

function validarEndereco(e, viacep) {
  e = e || {};
  const numero = texto(e.numero, 12);
  if (!numero) throw erro("Informe o número do endereço.");
  const logradouro = texto(viacep.logradouro || e.logradouro, 120);
  const bairro = texto(viacep.bairro || e.bairro, 80);
  if (!logradouro) throw erro("Informe a rua do endereço.");
  if (!bairro) throw erro("Informe o bairro.");
  return {
    cep: soDigitos(viacep.cep), logradouro, numero, complemento: texto(e.complemento, 60),
    bairro, cidade: texto(viacep.localidade, 80), uf: texto(viacep.uf, 2), referencia: texto(e.referencia, 120),
  };
}

// Order do Mercado Pago (API de Orders) -> status do pagamento do pedido.
// Só conta como pago quando a order foi processada e o valor pago cobre o total.
function statusOrder(o, totalCent) {
  const st = String((o && o.status) || "");
  const det = String((o && o.status_detail) || "");
  if (st === "processed") {
    const pago = Math.round(Number(o.total_paid_amount != null ? o.total_paid_amount : o.total_amount) * 100);
    return pago >= totalCent ? "pago" : "aguardando";
  }
  if (["created", "processing", "action_required", "in_process", "pending"].includes(st)) return "aguardando";
  if (st === "failed" || det === "rejected") return "recusado";
  if (st === "canceled" || st === "cancelled" || st === "expired") return "cancelado";
  if (st === "refunded" || st === "charged_back" || det === "refunded" || det === "partially_refunded") return "reembolsado";
  return null;
}

// Forma de pagamento usada, quando a order informa
function metodoOrder(o) {
  const p = o && o.transactions && Array.isArray(o.transactions.payments) ? o.transactions.payments.find((x) => x && x.status === "processed") || o.transactions.payments[0] : null;
  const m = p && p.payment_method ? p.payment_method : {};
  return String(m.type || m.id || "");
}

// Corpo da criação da order de Checkout Pro
function corpoOrder(id, p, volta) {
  const v = (c) => (c / 100).toFixed(2);
  const items = p.itens.map((i) => ({ title: (i.t + (i.variacao ? ` – ${i.variacao}` : "")).slice(0, 250), unit_price: v(i.unitCent), quantity: i.q }));
  if (p.freteCent > 0) items.push({ title: `Entrega: ${p.entrega.nome}`.slice(0, 250), unit_price: v(p.freteCent), quantity: 1 });
  const [nome, ...resto] = p.cliente.nome.split(" ");
  return {
    type: "online",
    processing_mode: "manual",
    total_amount: v(p.totalCent),
    external_reference: id,
    description: `Pedido #${p.numero} - Mari Presentes`,
    payer: { email: p.cliente.email, first_name: nome, last_name: resto.join(" ") },
    items,
    config: { online: { success_url: volta, pending_url: volta, failure_url: volta, auto_return: "approved" } },
  };
}

function erro(msg, status = 400) { const e = new Error(msg); e.status = status; e.publico = true; return e; }

module.exports = { centavos, soDigitos, texto, indexar, vendavel, montarItens, subtotalCent, qtdTotal, opcoesEntrega, pacote, lerCotacaoMelhorEnvio, validarCliente, validarEndereco, statusOrder, metodoOrder, corpoOrder, erro };
