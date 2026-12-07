/* Núcleo da loja: catálogo, carrinho (guardado no aparelho), cabeçalho e utilidades. */
(function () {
  var L = (window.LOJA = {});
  var $ = (L.$ = function (s, r) { return (r || document).querySelector(s); });
  L.esc = function (s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); };
  L.brl = function (n) { return Number(n).toLocaleString("pt-BR", { style: "currency", currency: "BRL" }); };
  L.brlc = function (c) { return L.brl(c / 100); };
  L.norm = function (x) { return String(x || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, ""); };

  var mem = {};
  L.ler = function (k, d) { try { var v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return k in mem ? mem[k] : d; } };
  L.gravar = function (k, v) { mem[k] = v; try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} };

  L.api = function (caminho, corpo, metodo) {
    return fetch("/api" + caminho, {
      method: metodo || (corpo ? "POST" : "GET"),
      headers: corpo ? { "Content-Type": "application/json" } : {},
      body: corpo ? JSON.stringify(corpo) : undefined,
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok) throw new Error(j.erro || "Não foi possível falar com a loja agora. Confira sua internet e tente de novo.");
        return j;
      });
    }, function () { throw new Error("Sem conexão com a loja. Confira sua internet e tente de novo."); });
  };

  /* ---------- catálogo ---------- */
  L.catalogo = function () {
    if (!L._cat) L._cat = Promise.all([
      fetch("catalogo.json", { cache: "no-cache" }).then(function (r) { return r.json(); }),
      fetch("config.json", { cache: "no-cache" }).then(function (r) { return r.json(); }).catch(function () { return {}; }),
    ]).then(function (a) {
      var D = a[0], idx = {};
      D.cats.forEach(function (c) { c.prods.forEach(function (p) { idx[p.id] = p; p.cat = c.t; }); });
      D.idx = idx; D.config = a[1];
      var t = D.tel ? (D.tel.length <= 11 ? "55" + D.tel : D.tel) : "";
      L.wa = function (msg) { return t ? "https://wa.me/" + t + "?text=" + encodeURIComponent(msg) : "#"; };
      L.telTxt = t ? "(" + t.slice(2, 4) + ") " + t.slice(4, 9) + "-" + t.slice(9) : "";
      return D;
    });
    return L._cat;
  };
  L.vendavel = function (p) {
    if (!p) return false;
    if (p.vars && p.vars.length) return p.vars.some(function (v) { return Number(v.p) > 0; });
    return !p.de && Number(p.preco) > 0;
  };
  L.precoDe = function (p, v) { return p.vars && p.vars.length ? Number((p.vars[v] || {}).p || 0) : Number(p.preco); };

  /* ---------- carrinho ---------- */
  var KEY = "mari-carrinho";
  L.carrinho = function () { var c = L.ler(KEY, []); return Array.isArray(c) ? c : []; };
  var salvar = function (c) { L.gravar(KEY, c); L.atualizarBadge(); document.dispatchEvent(new CustomEvent("carrinho")); };
  L.adicionar = function (id, v, q, obs) {
    var c = L.carrinho(), k = id + "|" + (v == null ? "" : v) + "|" + (obs || "");
    var e = c.find(function (x) { return x.k === k; });
    if (e) e.q = Math.min(99, e.q + q); else c.push({ k: k, id: id, v: v, q: q, obs: obs || "" });
    salvar(c);
  };
  L.mudarQtd = function (k, q) { var c = L.carrinho(); c.forEach(function (x) { if (x.k === k) x.q = Math.max(1, Math.min(99, q)); }); salvar(c); };
  L.remover = function (k) { salvar(L.carrinho().filter(function (x) { return x.k !== k; })); };
  L.limpar = function () { salvar([]); };
  L.qtd = function () { return L.carrinho().reduce(function (s, x) { return s + x.q; }, 0); };
  /* Confere o carrinho com o catálogo atual: preços sempre atualizados; itens que saíram do catálogo são retirados. */
  L.linhas = function (D) {
    var c = L.carrinho(), ok = [], saiu = [];
    c.forEach(function (x) {
      var p = D.idx[x.id], tem = p && L.vendavel(p) && (!(p.vars && p.vars.length) || (p.vars[x.v] && Number(p.vars[x.v].p) > 0));
      if (!tem) { saiu.push(x); return; }
      var preco = L.precoDe(p, x.v);
      ok.push({ k: x.k, id: x.id, v: x.v, q: x.q, obs: x.obs, p: p, variacao: p.vars && p.vars.length ? p.vars[x.v].n : "", preco: preco, sub: Math.round(preco * 100) * x.q });
    });
    if (saiu.length) salvar(c.filter(function (x) { return saiu.indexOf(x) < 0; }));
    return { linhas: ok, removidos: saiu.length, subtotal: ok.reduce(function (s, l) { return s + l.sub; }, 0) };
  };

  L.atualizarBadge = function () {
    var n = L.qtd();
    document.querySelectorAll("[data-badge]").forEach(function (b) { b.textContent = n; b.hidden = !n; });
    document.querySelectorAll("[data-cart-btn]").forEach(function (b) { b.setAttribute("aria-label", "Carrinho, " + (n === 1 ? "1 item" : n + " itens")); });
  };

  /* ---------- aviso rápido ---------- */
  var tt;
  L.toast = function (msg, botao, acao) {
    var t = $("#toast");
    if (!t) { t = document.createElement("div"); t.id = "toast"; t.className = "toast"; t.setAttribute("role", "status"); document.body.appendChild(t); }
    t.innerHTML = "<span>" + L.esc(msg) + "</span>" + (botao ? "<button type='button'>" + L.esc(botao) + "</button>" : "");
    t.hidden = false;
    if (botao) t.querySelector("button").onclick = function () { t.hidden = true; acao(); };
    clearTimeout(tt); tt = setTimeout(function () { t.hidden = true; }, 4500);
  };

  /* ---------- pedidos feitos neste aparelho ---------- */
  L.meusPedidos = function () { return L.ler("mari-pedidos", []); };
  L.guardarPedido = function (p) {
    var l = L.meusPedidos().filter(function (x) { return x.id !== p.id; });
    l.unshift(p); L.gravar("mari-pedidos", l.slice(0, 20));
  };

  document.addEventListener("DOMContentLoaded", L.atualizarBadge);
  window.addEventListener("storage", function (e) { if (e.key === KEY) { L.atualizarBadge(); document.dispatchEvent(new CustomEvent("carrinho")); } });
})();
