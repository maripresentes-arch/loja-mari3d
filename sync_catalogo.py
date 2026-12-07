#!/usr/bin/env python3
"""Copia o catálogo público para dentro da loja.

Lê dados.js e as fotos do site do catálogo (mari-presentes-63547.web.app),
gera public/catalogo.json e mantém public/fotos com só as fotos em uso.
Se o catálogo estiver fora do ar, nada é alterado e a loja segue com a última cópia.

Uso:
  python sync_catalogo.py                     # baixa do site do catálogo
  python sync_catalogo.py /caminho/public     # usa uma cópia local (pasta public do catálogo)
"""
import json, os, re, shutil, sys, urllib.request

ORIGEM = os.environ.get("CATALOGO_URL", "https://mari-presentes-63547.web.app").rstrip("/")
DEST = os.path.join(os.path.dirname(os.path.abspath(__file__)), "public")
local = sys.argv[1] if len(sys.argv) > 1 else None


def ler(caminho):
    if local:
        with open(os.path.join(local, caminho), "rb") as f:
            return f.read()
    req = urllib.request.Request(f"{ORIGEM}/{caminho}", headers={"User-Agent": "loja-mari3d-sync"})
    with urllib.request.urlopen(req, timeout=60) as r:
        return r.read()


try:
    js = ler("dados.js").decode("utf-8")
    dados = json.loads(js[js.index("=") + 1:].strip().rstrip(";"))
except Exception as e:  # catálogo fora do ar ou formato inesperado: mantém a última cópia
    print("AVISO: não foi possível ler o catálogo:", e)
    sys.exit(0)

if not dados.get("cats"):
    print("AVISO: catálogo veio vazio; mantendo a última cópia.")
    sys.exit(0)

os.makedirs(os.path.join(DEST, "fotos"), exist_ok=True)
tenho = set(os.listdir(os.path.join(DEST, "fotos")))
usadas = set()
for c in dados["cats"]:
    for p in c["prods"]:
        foto = p.get("foto") or ""
        m = re.fullmatch(r"fotos/([A-Za-z0-9_-]+\.(?:webp|jpg|jpeg|png))", foto)
        if not m:
            p["foto"] = ""
            continue
        nome = m.group(1)
        usadas.add(nome)
        if nome not in tenho:
            try:
                with open(os.path.join(DEST, "fotos", nome), "wb") as f:
                    f.write(ler(foto))
                print("foto nova:", nome)
            except Exception as e:
                print("AVISO: foto não baixada:", nome, e)
                usadas.discard(nome)
                p["foto"] = ""

for nome in tenho - usadas:
    os.remove(os.path.join(DEST, "fotos", nome))
    print("foto sem uso removida:", nome)

try:
    logo = ler("logo.webp")
    with open(os.path.join(DEST, "logo.webp"), "wb") as f:
        f.write(logo)
except Exception:
    pass

with open(os.path.join(DEST, "catalogo.json"), "w", encoding="utf-8") as f:
    json.dump(dados, f, ensure_ascii=False, separators=(",", ":"))
print("catálogo copiado:", sum(len(c["prods"]) for c in dados["cats"]), "produtos em", len(dados["cats"]), "categorias")
