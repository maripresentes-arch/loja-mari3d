"use strict";
const test = require("node:test");
const assert = require("node:assert");
const L = require("./logica");

const catalogo = { cats: [{ prods: [
  { id: "a", t: "Chaveiro", preco: 12.5, de: false, vars: [] },
  { id: "b", t: "Troféu", preco: 30, de: true, vars: [{ n: "P", p: 30 }, { n: "G", p: 45.9 }] },
  { id: "c", t: "Sob consulta", preco: 20, de: true, vars: [] },
] }] };
const config = JSON.parse(require("fs").readFileSync(__dirname + "/../public/config.json", "utf8"));

test("preço vem do catálogo, não do navegador", () => {
  const it = L.montarItens([{ id: "a", q: 2, preco: 0.01 }, { id: "b", v: 1, q: 1, obs: "Nome: Ana" }], catalogo);
  assert.strictEqual(it[0].subtotalCent, 2500);
  assert.strictEqual(it[1].unitCent, 4590);
  assert.strictEqual(it[1].variacao, "G");
  assert.strictEqual(L.subtotalCent(it), 7090);
});

test("recusa itens inválidos", () => {
  assert.throws(() => L.montarItens([{ id: "c", q: 1 }], catalogo), /não está mais disponível/);
  assert.throws(() => L.montarItens([{ id: "b", v: 9, q: 1 }], catalogo), /opção válida/);
  assert.throws(() => L.montarItens([{ id: "a", q: 0 }], catalogo), /Quantidade/);
  assert.throws(() => L.montarItens([], catalogo), /vazio/);
});

test("entrega por CEP", () => {
  const sp = L.opcoesEntrega(config, "05521-000", "SP", []).map((o) => o.id);
  assert.deepStrictEqual(sp, ["retirada", "motoboy", "fixo"]);
  const ba = L.opcoesEntrega(config, "40000000", "BA", [{ id: "me_1", valorCent: 3000 }]);
  assert.deepStrictEqual(ba.map((o) => o.id), ["retirada", "fixo", "me_1"]);
  assert.strictEqual(ba[1].valorCent, 4000);
});

test("cotação Melhor Envio", () => {
  const r = L.lerCotacaoMelhorEnvio([{ id: 1, name: "PAC", price: "21.30", delivery_time: 7, company: { name: "Correios" } }, { id: 2, name: "SEDEX", error: "x" }]);
  assert.deepStrictEqual(r.map((o) => [o.id, o.valorCent, o.nome]), [["me_1", 2130, "Correios PAC"]]);
});

test("cliente", () => {
  assert.deepStrictEqual(L.validarCliente({ nome: " Ana Souza ", email: "ANA@x.com", tel: "(11) 91234-5678" }), { nome: "Ana Souza", email: "ana@x.com", tel: "11912345678" });
  assert.throws(() => L.validarCliente({ nome: "Ana", email: "a@x.com", tel: "11912345678" }), /sobrenome/);
});

test("status da order do Mercado Pago", () => {
  assert.strictEqual(L.statusOrder({ status: "processed", status_detail: "accredited", total_paid_amount: "95.00" }, 9500), "pago");
  assert.strictEqual(L.statusOrder({ status: "processed", total_paid_amount: "50.00" }, 9500), "aguardando");
  assert.strictEqual(L.statusOrder({ status: "action_required" }, 9500), "aguardando");
  assert.strictEqual(L.statusOrder({ status: "failed" }, 9500), "recusado");
  assert.strictEqual(L.statusOrder({ status: "expired" }, 9500), "cancelado");
  assert.strictEqual(L.statusOrder({ status: "refunded" }, 9500), "reembolsado");
  assert.strictEqual(L.metodoOrder({ transactions: { payments: [{ status: "processed", payment_method: { id: "pix", type: "bank_transfer" } }] } }), "bank_transfer");
});

test("corpo da order soma igual ao total", () => {
  const p = { numero: 1001, cliente: { nome: "Ana Souza", email: "a@x.com" }, entrega: { nome: "Motoboy" }, freteCent: 1500, totalCent: 17500,
    itens: [{ t: "Kit", variacao: "", unitCent: 8000, q: 2 }] };
  const b = L.corpoOrder("abcdefghij12", p, "https://x/pedido");
  const soma = b.items.reduce((s, i) => s + Math.round(Number(i.unit_price) * 100) * i.quantity, 0);
  assert.strictEqual(soma, 17500);
  assert.strictEqual(b.total_amount, "175.00");
  assert.strictEqual(b.type, "online");
  assert.strictEqual(b.processing_mode, "manual");
  assert.strictEqual(b.config.online.auto_return, "approved");
});
