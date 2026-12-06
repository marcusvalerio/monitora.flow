"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { OlhoCarregando } from "../ui/Geometria";
import { Pin, Star, TriangleAlert, Search, LocateFixed, TrainFront, Warehouse, BusFront, MapPin, X, Clock, CloudRain, Gauge, ChevronRight, Info, Navigation } from "lucide-react";
import BottomSheet from "./BottomSheet";
import { PAINEL_LATERAL, PAISAGEM } from "../ui/telas";
import SearchSheet from "../ui/SearchSheet";
import { EmptyState, ErrorState, LastUpdated, Skel } from "../ui/estados";
import { J, distKm, fmtDist, get, gravar, ha, horaLocal, lembrar, ler, minhaPosicao } from "../ui/util";
import type { Ponto, VeiculoMapa } from "./TransitMap";
import AvisarChegada from "./AvisarChegada";
import { acumulado, mesmoDestino, projetar, type Trajeto } from "../../src/lib/trajeto";
import { NumeroRolante } from "../ui/Numero";
import estacoesJson from "../../src/data/estacoes-brt.json";

const ESTACOES = estacoesJson.estacoes;

const TransitMap = dynamic(() => import("./TransitMap"), { ssr: false, loading: () => <div className="map-carregando"><OlhoCarregando rotulo="Carregando o mapa" /></div> });

const K_PONTO = "monitora:mob:ponto", K_LINHA = "monitora:mob:linha", K_RECENTES = "monitora:mob:recentes", K_SENTIDO = "monitora:mob:sentido";

const rotuloTipo = (p: Ponto & { status?: string }) => p.status === "planejada" ? "Planejada · ainda não opera" : (p.tipo === "terminal" ? `Terminal BRT${p.corredor ? ` · ${p.corredor}` : ""}` : p.tipo === "estacao" ? `BRT ${p.corredor ?? ""}`.trim() : [p.rua, p.bairro].filter(Boolean).join(" · ") || "Parada de ônibus");
const IconePonto = ({ p }: { p: Pick<Ponto, "tipo"> }) => (p.tipo === "terminal" ? <Warehouse aria-hidden /> : p.tipo === "estacao" ? <TrainFront aria-hidden /> : <BusFront aria-hidden />);
const eta = (min: number) => Math.max(1, Math.round(min));
/** Nome do GTFS ("Terminal Mato Alto: Norte :: Linhas 853 e SV853") → nome curto + complemento (sentido, plataforma). */
export function nomeParada(n: string | null | undefined): { nome: string; sub: string } {
  const [base, ...det] = String(n ?? "").split("::").map((x) => x.trim());
  const i = base.indexOf(":");
  const nome = i > 0 ? base.slice(0, i).trim() : base;
  const sub = [i > 0 ? base.slice(i + 1).trim() : "", ...det].filter(Boolean).join(" · ");
  return { nome: nome || String(n ?? ""), sub };
}

/** Memória da tela enquanto o app está aberto (sobrevive à troca de aba; recarregar a página volta ao que foi gravado no aparelho). */
const M: Partial<{ ponto: Ponto | null; linha: string | null; nivel: 0 | 1 | 2; info: J | null; chegada: J | null; veiculos: J | null; veiculoSel: string | null;
  seguindo: boolean; trajeto: Trajeto[] | null; sentido: string | null; modoLinha: "BRT" | "BUS" | null; linhaSemPonto: boolean; salvo: boolean; trajetoDe: string; desce: string | null; paradasLinha: J | null; dadosFixas: Record<string, { v?: J; c?: J; t?: Trajeto[] | null }> }> = {};
const K_MODO = "monitora:mob:modo";
const K_TIPO = "monitora:mob:tipo"; // escolha visível BRT × Ônibus (abre a busca já no tipo certo)
const K_FAVORITOS = "monitora:mob:favoritos";
/** Até 3 linhas fixadas por ponto (só no aparelho): a parada mostra a próxima de cada uma. */
const K_FIXAS = "monitora:mob:fixas", MAX_FIXAS = 3;
type Fixa = { linha: string; modo: "BRT" | "BUS" | null };
const K_NOVIDADE = "monitora:novidade:sppo-2026";
/** Trajeto do dia a dia salvo no aparelho: abre com um toque já com sentido e descida escolhidos. */
type Favorito = { id: string; ponto: Ponto; linha: string; sentido: string | null; desce: string | null; modo: "BRT" | "BUS" | null };

export default function MobilidadeApp() {
  const [jaRestaurado] = useState(() => !!M.salvo);
  const [ponto, setPonto] = useState<Ponto | null>(() => M.ponto ?? null);
  const [linha, setLinha] = useState<string | null>(() => M.linha ?? null);
  const [buscando, setBuscando] = useState(false);
  const [nivel, setNivel] = useState<0 | 1 | 2>(() => M.nivel ?? 1);
  const [padB, setPadB] = useState(0);
  const [eu, setEu] = useState<{ lat: number; lng: number } | null>(null);
  const [perto, setPerto] = useState<J | null>(null);
  const [info, setInfo] = useState<J | null>(() => M.info ?? null);
  const [chegada, setChegada] = useState<J | null>(() => M.chegada ?? null);
  const [veiculos, setVeiculos] = useState<J | null>(() => M.veiculos ?? null);
  const [veiculoSel, setVeiculoSelS] = useState<string | null>(() => M.veiculoSel ?? null);
  const [seguindo, setSeguindo] = useState(() => M.seguindo ?? false);
  const [recentrar, setRecentrar] = useState(0);
  // estação onde a pessoa vai DESCER (id); a estimativa passa a ser até lá
  const [desce, setDesce] = useState<string | null>(() => M.desce ?? null);
  const [paradasLinha, setParadasLinha] = useState<J | null>(() => M.paradasLinha ?? null);
  const setVeiculoSel = (id: string | null) => { setVeiculoSelS(id); setSeguindo(false); };
  const [clima, setClima] = useState<J | null>(null);
  const [rua, setRua] = useState<J | null>(null);
  const [trajeto, setTrajeto] = useState<Trajeto[] | null>(() => M.trajeto ?? null);
  // sentido escolhido = destino do trajeto oficial (trip_headsign do GTFS); null = todos
  const [sentido, setSentidoS] = useState<string | null>(() => M.sentido ?? null);
  // modo da linha acompanhada (vem do catálogo, via busca/estação): BRT ou BUS; null = o servidor decide pelo catálogo
  const [modoLinha, setModoLinha] = useState<"BRT" | "BUS" | null>(() => M.modoLinha ?? null);
  const [tipo, setTipoS] = useState<"brt" | "sppo">("brt");
  useEffect(() => { setTipoS(ler<"brt" | "sppo">(K_TIPO, "brt")); }, []);
  const setTipo = (t: "brt" | "sppo") => { setTipoS(t); gravar(K_TIPO, t); };
  const setSentido = (s: string | null) => { setSentidoS(s); gravar(K_SENTIDO, s); setVeiculoSel(null); };
  useEffect(() => { gravar(K_MODO, modoLinha); }, [modoLinha]);
  const [, tique] = useState(0);
  const desktop = useRef(false), paisagem = useRef(false), ladoEsq = useRef(416);
  // Diagnóstico: ?debug=1 (qualquer ambiente) ou desenvolvimento local
  const [debug, setDebug] = useState(false);
  useEffect(() => { setDebug(process.env.NODE_ENV !== "production" || new URLSearchParams(location.search).get("debug") === "1"); }, []);
  const linhaSemPonto = useRef(M.linhaSemPonto ?? false);
  // continuidade entre abas: o estado vive na memória do app enquanto ele está aberto (trocar para Clima e voltar não zera nada)
  Object.assign(M, { ponto, linha, nivel, info, chegada, veiculos, veiculoSel, seguindo, trajeto, sentido, modoLinha, linhaSemPonto: linhaSemPonto.current, salvo: true, desce, paradasLinha });

  useEffect(() => {
    const mq = window.matchMedia(PAINEL_LATERAL), mqP = window.matchMedia(PAISAGEM);
    // largura real ocupada pelo painel lateral (inclui a área do entalhe no celular deitado)
    const medir = () => {
      desktop.current = mq.matches; paisagem.current = mqP.matches;
      requestAnimationFrame(() => { const r = document.querySelector(".mob .sheet")?.getBoundingClientRect(); ladoEsq.current = r && desktop.current ? Math.round(r.right) : 416; tique((x) => x + 1); });
    };
    window.addEventListener("resize", medir);
    medir(); mq.addEventListener("change", medir); mqP.addEventListener("change", medir);
    if (!jaRestaurado) { setPonto(ler<Ponto | null>(K_PONTO, null)); setLinha(ler<string | null>(K_LINHA, null)); setSentidoS(ler<string | null>(K_SENTIDO, null)); setModoLinha(ler<"BRT" | "BUS" | null>(K_MODO, null)); }
    const t = setInterval(() => tique((x) => x + 1), 5000);
    return () => { clearInterval(t); mq.removeEventListener("change", medir); mqP.removeEventListener("change", medir); window.removeEventListener("resize", medir); };
  }, []);

  const escolherPonto = useCallback((p: Ponto) => {
    setPonto(p); setInfo(null); setChegada(null); setVeiculoSel(null);
    const manter = linhaSemPonto.current;
    linhaSemPonto.current = false;
    setLinha((l) => { const fica = manter ? l : null; gravar(K_LINHA, fica); return fica; });
    if (!manter) setVeiculos(null);
    gravar(K_PONTO, p); if (!p.id.startsWith("gps:")) lembrar(K_RECENTES, p); setBuscando(false); setNivel(1);
  }, []);
  const acompanhar = (l: string | null, destino?: string | null, modo?: "BRT" | "BUS" | null) => { setModoLinha(l && ponto ? modo ?? (ponto.fonte === "brt" ? "BRT" : "BUS") : null); setSentidoS(destino ?? null); gravar(K_SENTIDO, destino ?? null); setLinha(l); gravar(K_LINHA, l); setChegada(null); setVeiculos(null); setVeiculoSel(null); setNivel(l ? 0 : 1); };
  const escolherLinha = (l: string, modo?: "BRT" | "BUS") => {
    setModoLinha(modo ?? null);
    setBuscando(false); setVeiculoSel(null); setChegada(null); setVeiculos(null);
    setLinha(l); gravar(K_LINHA, l); setSentido(null);
    if (!ponto) { linhaSemPonto.current = true; setNivel(1); } else setNivel(0);
  };
  // favoritos (só no aparelho)
  const desceFavorito = useRef<string | null>(null);
  const [favoritos, setFavoritos] = useState<Favorito[]>([]);
  useEffect(() => { setFavoritos(ler<Favorito[]>(K_FAVORITOS, [])); }, []);

  // ---------- linhas fixadas no ponto (até 3) ----------
  const [todasFixas, setTodasFixas] = useState<Record<string, Fixa[]>>({});
  useEffect(() => { setTodasFixas(ler<Record<string, Fixa[]>>(K_FIXAS, {})); }, []);
  const fixas: Fixa[] = ponto ? todasFixas[ponto.id] ?? [] : [];
  const alternarFixa = (f: Fixa) => {
    if (!ponto) return;
    const atual = todasFixas[ponto.id] ?? [];
    const tem = atual.some((x) => x.linha === f.linha && x.modo === f.modo);
    if (!tem && atual.length >= MAX_FIXAS) return;
    const nova = { ...todasFixas, [ponto.id]: tem ? atual.filter((x) => !(x.linha === f.linha && x.modo === f.modo)) : [...atual, f] };
    if (!nova[ponto.id].length) delete nova[ponto.id];
    setTodasFixas(nova); gravar(K_FIXAS, nova);
  };
  const [dadosFixas, setDadosFixas] = useState<Record<string, { v?: J; c?: J; t?: Trajeto[] | null }>>(() => M.dadosFixas ?? {});
  useEffect(() => { M.dadosFixas = dadosFixas; }, [dadosFixas]);
  const chaveFixas = ponto && !linha ? fixas.map((f) => `${f.modo}:${f.linha}`).join(",") : "";
  useEffect(() => {
    if (!ponto || linha || !fixas.length) return;
    let vivo = true;
    const k = (f: Fixa) => `${f.modo}:${f.linha}`;
    const q = (f: Fixa) => (f.modo ? `?modo=${f.modo}` : "");
    for (const f of fixas) {
      if (dadosFixas[k(f)]?.t !== undefined) continue;
      get(`/linhas/${encodeURIComponent(f.linha)}/trajeto${q(f)}`).then((r) => vivo && setDadosFixas((d) => ({ ...d, [k(f)]: { ...d[k(f)], t: r.trajetos ?? null } })));
    }
    const carregar = () => Promise.all(fixas.map(async (f) => {
      const [v, c] = await Promise.all([
        get(`/linhas/${encodeURIComponent(f.linha)}/veiculos${q(f)}`),
        get(`/chegada?linha=${encodeURIComponent(f.linha)}&lat=${ponto.lat}&lng=${ponto.lng}`),
      ]);
      if (vivo) setDadosFixas((d) => ({ ...d, [k(f)]: { ...d[k(f)], v: { ...v, em: Date.now() }, c } }));
    }));
    carregar();
    const t = setInterval(() => { if (!document.hidden) carregar(); }, 10_000);
    return () => { vivo = false; clearInterval(t); };
  }, [ponto?.id, linha, chaveFixas]); // eslint-disable-line react-hooks/exhaustive-deps
  const idFav = ponto && linha ? `${ponto.id}|${linha}|${sentido ?? ""}` : null;
  const ehFavorito = !!idFav && favoritos.some((f) => f.id === idFav);
  const alternarFavorito = () => {
    if (!idFav || !ponto || !linha) return;
    const lista = ehFavorito ? favoritos.filter((f) => f.id !== idFav)
      : [{ id: idFav, ponto, linha, sentido: sentido ?? null, desce, modo: modoLinha }, ...favoritos].slice(0, 6);
    setFavoritos(lista); gravar(K_FAVORITOS, lista);
  };
  const abrirFavorito = (f: Favorito) => {
    linhaSemPonto.current = false; desceFavorito.current = f.desce;
    setPonto(f.ponto); gravar(K_PONTO, f.ponto); setInfo(null); setModoLinha(f.modo);
    setSentidoS(f.sentido); gravar(K_SENTIDO, f.sentido); setLinha(f.linha); gravar(K_LINHA, f.linha);
    setChegada(null); setVeiculos(null); setVeiculoSel(null); setNivel(0);
  };
  const limpar = () => { linhaSemPonto.current = false; setPonto(null); setLinha(null); gravar(K_PONTO, null); gravar(K_LINHA, null); setInfo(null); setVeiculos(null); setChegada(null); setNivel(1); };

  // estação/parada: linhas e próximos veículos (20 s)
  useEffect(() => {
    if (!ponto) return;
    let vivo = true;
    const carregar = async () => {
      if (ponto.id.startsWith("gps:")) { if (vivo) setInfo({ em: Date.now(), observado: [], programado: { linhas: [] } }); return; }
      const r = ponto.fonte === "brt" ? await get(`/estacoes/${encodeURIComponent(ponto.id)}`) : await get(`/paradas/${encodeURIComponent(ponto.id)}/linhas`);
      if (vivo) setInfo({ ...r, em: Date.now() });
    };
    carregar();
    get(`/tempo?lat=${ponto.lat.toFixed(2)}&lng=${ponto.lng.toFixed(2)}`).then((r) => vivo && setClima(r));
    get(`/agora?lat=${ponto.lat}&lng=${ponto.lng}`).then((r) => vivo && setRua(r));
    const t = setInterval(() => { if (!document.hidden && !linha) carregar(); }, 20_000);
    return () => { vivo = false; clearInterval(t); };
  }, [ponto, linha]);

  // trajeto oficial da linha (GTFS; hoje só BRT)
  useEffect(() => {
    const k = `${linha}|${modoLinha}`;
    if (M.trajetoDe !== k) setTrajeto(null); // voltando de outra aba com a mesma linha: mantém o desenho enquanto atualiza
    if (!linha) return;
    let vivo = true;
    get(`/linhas/${encodeURIComponent(linha)}/trajeto${modoLinha ? `?modo=${modoLinha}` : ""}`).then((r) => { if (vivo && r.trajetos?.length) { setTrajeto(r.trajetos); M.trajetoDe = k; } });
    return () => { vivo = false; };
  }, [linha, modoLinha]);

  // estações/paradas ao longo da linha (para "até onde você vai?")
  useEffect(() => {
    if (!linha) { setParadasLinha(null); return; }
    if (paradasLinha?.linha === linha && (!modoLinha || paradasLinha?.modo === modoLinha)) return;
    let vivo = true;
    get(`/linhas/${encodeURIComponent(linha)}/paradas${modoLinha ? `?modo=${modoLinha}` : ""}`).then((r) => { if (vivo && r.trajetos) setParadasLinha(r); });
    return () => { vivo = false; };
  }, [linha, modoLinha]); // eslint-disable-line react-hooks/exhaustive-deps
  // trocar estação, linha ou sentido zera o destino
  const chaveDesce = useRef(`${ponto?.id}|${linha}|${sentido}`);
  useEffect(() => { const k = `${ponto?.id}|${linha}|${sentido}`; if (chaveDesce.current !== k) { chaveDesce.current = k; setDesce(desceFavorito.current); desceFavorito.current = null; } }, [ponto, linha, sentido]);

  // acompanhamento de linha: veículos + chegada (10 s)
  useEffect(() => {
    if (!linha) return;
    let vivo = true;
    const carregar = async () => {
      const [c, v] = await Promise.all([
        ponto ? get(`/chegada?linha=${encodeURIComponent(linha)}&lat=${ponto.lat}&lng=${ponto.lng}`) : Promise.resolve(null),
        get(`/linhas/${encodeURIComponent(linha)}/veiculos${modoLinha ? `?modo=${modoLinha}` : ""}`),
      ]);
      if (vivo) { if (c) setChegada({ ...c, em: Date.now() }); setVeiculos({ ...v, em: Date.now() }); }
    };
    carregar();
    const t = setInterval(() => { if (!document.hidden) carregar(); }, 10_000);
    const volta = () => { if (!document.hidden) carregar(); };
    document.addEventListener("visibilitychange", volta);
    return () => { vivo = false; clearInterval(t); document.removeEventListener("visibilitychange", volta); };
  }, [ponto, linha, modoLinha]);

  const pertoDeMim = async () => {
    setPerto({ carregando: true });
    const p = await minhaPosicao();
    if ("erro" in p) { setPerto({ erro: `${p.erro} Pesquise uma estação para continuar.` }); return; }
    setEu(p);
    // Linha escolhida sem ponto: embarca no trecho do trajeto oficial mais perto de você (não manda para estação ou ponto final)
    if (linha && !ponto) {
      const perto = pontoNoTrajeto(p, trajetoVisivel ?? trajeto, modoLinha);
      if (perto && !("longeM" in perto)) { setPerto(null); linhaSemPonto.current = true; escolherPonto(perto); return; }
      if (perto) { setPerto({ longe: perto.longeM }); return; }
    }
    const [e, pa] = await Promise.all([get(`/estacoes?lat=${p.lat}&lng=${p.lng}&raio=3000&limite=5`), get(`/paradas?lat=${p.lat}&lng=${p.lng}&raio=500&limite=5`)]);
    setPerto({ estacoes: e.estacoes ?? [], paradas: pa.paradas ?? [] });
  };

  // sentidos da linha: destinos distintos do trajeto oficial
  const sentidos: string[] = useMemo(() => [...new Set((trajeto ?? []).map((t) => t.destino))], [trajeto]);
  const sentidoValido = sentido ? sentidos.find((d) => d === sentido) ?? sentidos.find((d) => mesmoDestino(d, sentido)) ?? null : null;
  const todos: J[] = veiculos?.observado ?? [];
  const lista: J[] = sentidoValido ? todos.filter((v) => mesmoDestino(v.destino, sentidoValido)) : todos;
  const trajetoVisivel = useMemo(() => (trajeto && sentidoValido ? trajeto.filter((t) => t.destino === sentidoValido) : trajeto), [trajeto, sentidoValido]);
  const veiculosMapa: VeiculoMapa[] = useMemo(() => lista.map((v) => ({
    id: v.id, fonte: v.fonte, linha: v.linha, destino: v.destino, lat: v.lat, lng: v.lng, rumo: v.rumo, parado: v.parado, idadeS: v.idadeS, estado: v.routeState ?? null, shapeId: v.shapeId ?? null,
    rotulo: `${v.fonte === "brt" ? "BRT" : "Ônibus"} da linha ${v.linha}${v.destino ? `, sentido ${v.destino}` : ""}, ${v.parado ? "parado" : `a ${v.velocidadeKmh} km/h`}${v.routeState === "OFF_ROUTE" ? ", fora do trajeto esperado" : v.routeState === "UNCERTAIN" ? ", posição incerta" : v.routeState === "STALE" ? ", posição desatualizada" : ""}, atualizado ${ha(v.em)}`,
  })), [veiculos, sentidoValido]); // eslint-disable-line react-hooks/exhaustive-deps

  // chegadas do sentido escolhido (a estimativa é por veículo; filtramos pelos veículos do sentido)
  const idsSentido = new Set(lista.map((v) => v.id));
  const chegadasLinhaReta: J[] = (chegada?.calculado?.chegadas ?? []).filter((c: J) => !sentidoValido || idsSentido.has(`${c.fonte}:${c.veiculo}`));
  // Chegada pelo TRAJETO (não depende de o veículo estar andando na hora): todo veículo do sentido, casado ao trajeto
  // oficial e ainda ANTES da estação, entra com o tempo programado do trecho; com viagem oficial (GTFS-Realtime),
  // usa a sequência de paradas. A estimativa em linha reta da /chegada fica só para quem não tem trajeto.
  const chegadas: J[] = useMemo(() => mesclarChegadas(ponto, lista, trajetoVisivel, chegadasLinhaReta), [ponto, lista, trajetoVisivel, chegada]); // eslint-disable-line react-hooks/exhaustive-deps
  const prox: J | null = chegadas[0] ?? null;
  // linhas fixadas: próxima chegada de cada uma, só pelos trajetos que passam neste ponto
  const resumoFixas = useMemo(() => {
    if (!ponto || linha || !fixas.length) return null;
    return fixas.map((f) => {
      const d = dadosFixas[`${f.modo}:${f.linha}`];
      const frota: J[] = d?.v?.observado ?? [];
      const trajs = (d?.t ?? []).filter((t) => { const e = projetar(ponto.lat, ponto.lng, t.coords, acumulado(t.coords)); return !!e && e.distM < 300; });
      const ch = d?.v ? mesclarChegadas(ponto, frota, trajs, d?.c?.calculado?.chegadas ?? []) : null;
      const idsT = new Set(trajs.map((t) => t.shapeId));
      return { ...f, carregando: !d?.v, erro: !!d?.v?.erro, prox: ch?.[0] ?? null, frota: trajs.length ? frota.filter((v) => idsT.has(v.shapeId)) : frota, trajs };
    }).sort((a, b) => (a.prox?.etaMin ?? 1e9) - (b.prox?.etaMin ?? 1e9));
  }, [ponto, linha, chaveFixas, dadosFixas]); // eslint-disable-line react-hooks/exhaustive-deps
  const mapaFixas = useMemo(() => resumoFixas ? {
    veiculos: resumoFixas.flatMap((r) => r.frota.map((v): VeiculoMapa => ({
      id: v.id, fonte: v.fonte, linha: v.linha, destino: v.destino, lat: v.lat, lng: v.lng, rumo: v.rumo, parado: v.parado, idadeS: v.idadeS, estado: v.routeState ?? null, shapeId: v.shapeId ?? null,
      rotulo: `${v.fonte === "brt" ? "BRT" : "Ônibus"} da linha ${v.linha}${v.destino ? `, sentido ${v.destino}` : ""}, atualizado ${ha(v.em)}`,
    }))),
    trajetos: resumoFixas.flatMap((r) => r.trajs),
  } : null, [resumoFixas]);
  // no mapa, só o veículo que vai te pegar (ou o selecionado) fica em destaque; os outros ficam apagados
  const destaqueId = veiculoSel ?? (prox ? `${prox.fonte}:${prox.veiculo}` : null);
  const veiculosMapaVis = useMemo(() => veiculosMapa.map((v) => ({ ...v, apagado: !!destaqueId && v.id !== destaqueId })), [veiculosMapa, destaqueId]);
  const ehBrt = ponto?.fonte === "brt" || lista.some((v) => v.fonte === "brt");
  const viagem = useMemo(() => viagemAte(ponto, sentidoValido, paradasLinha, desce), [ponto, sentidoValido, paradasLinha, desce]);
  // espera no ponto de embarque: chegada do próximo ônibus ou, no terminal de origem, a próxima saída
  const saida = useMemo(() => ponto && linha ? proximaSaida(ponto, trajetoVisivel, todos, veiculos?.operacao) : null, [ponto, linha, trajetoVisivel, todos, veiculos]);
  const esperaDest: number | null = prox ? prox.etaMin ?? null : saida?.proximaMin ?? null;
  const sel = lista.find((v) => v.id === veiculoSel) ?? null;
  const caminhadaMin = eu && ponto ? (distKm(eu, ponto) * 1000 * 1.3) / 80 : null;
  // se não dá tempo de pegar o próximo a pé, aponta o primeiro que dá (chegadas do sentido escolhido)
  const alcancavel = caminhadaMin != null && caminhadaMin >= 1 && caminhadaMin <= 30
    ? (esperaDest != null && esperaDest >= caminhadaMin ? { espera: esperaDest, proximo: false }
      : (() => { const c = chegadas.find((x: J) => x.etaMin != null && x.etaMin >= caminhadaMin); return c ? { espera: c.etaMin as number, proximo: true } : null; })())
    : null;
  const saiaEm = alcancavel && caminhadaMin != null ? alcancavel.espera - caminhadaMin : null;
  // ritmo pelo GPS: progresso real do veículo ao longo do trajeto (s) entre leituras distintas, últimos 10 min
  const amostras = useRef<{ id: string; pts: { t: number; s: number; odo: number | null }[] }>({ id: "", pts: [] });
  const falta = useMemo(() => {
    // destino: a estação de descida escolhida (se estiver à frente do veículo) ou o fim do trajeto
    const tp = sel && desce ? (paradasLinha?.trajetos as J[] | undefined)?.find((t) => t.shapeId === sel.shapeId) : null;
    const pd = tp ? (tp.paradas as J[]).find((p) => p.id === desce) : null;
    const f = faltaDoTrajeto(sel, trajetoVisivel, pd ? { s: pd.s, nome: pd.nome } : null);
    if (!f || !sel) return f;
    const a = amostras.current;
    if (a.id !== sel.id) { a.id = sel.id; a.pts = []; }
    const t = Date.parse(sel.em);
    const odo = typeof sel.hodometroKm === "number" ? sel.hodometroKm : null;
    const ult = a.pts[a.pts.length - 1];
    // checagem de coerência (BRT): salto de posição muito maior que o hodômetro andou = salto de GPS → amostra descartada
    const salto = ult && odo != null && ult.odo != null && Math.abs(f.s - ult.s) > (odo - ult.odo) * 1000 * 1.6 + 300;
    if ((!ult || ult.t !== t) && !salto) a.pts.push({ t, s: f.s, odo });
    a.pts = a.pts.filter((p) => t - p.t <= 300_000); // janela curta: o ritmo de agora, não o tempo parado no terminal
    const p0 = a.pts[0], dt = (t - p0.t) / 1000;
    // distância real: hodômetro (BRT) quando houver nas duas pontas; senão o avanço projetado no trajeto
    const ds = p0.odo != null && odo != null ? (odo - p0.odo) * 1000 : f.s - p0.s;
    const kmh = dt > 0 ? (ds / dt) * 3.6 : 0;
    // ritmo GPS só vale se for plausível (8–80 km/h) e não destoar demais do programado (×0,5 a ×2); senão, fica o programado
    let etaGpsMin = dt >= 120 && kmh >= 8 && kmh <= 80 ? (f.restM / (ds / dt)) / 60 : null;
    // estação de descida pela sequência oficial de paradas da viagem (GTFS-Realtime + stop_times), quando houver
    const prox: J[] | null = sel.viagem?.proximas ?? null;
    const alvoNome = desce ? (paradasLinha?.trajetos as J[] | undefined)?.flatMap((t) => t.paradas as J[]).find((p) => p.id === desce)?.nome : null;
    const naSeq = prox ? (desce ? prox.find((p) => p.estacao === desce || (alvoNome && p.nome === alvoNome)) : prox[prox.length - 1]) : null;
    const etaProgMin = naSeq ? naSeq.min : f.etaProgMin;
    if (etaGpsMin != null && etaProgMin != null && (etaGpsMin > etaProgMin * 2 || etaGpsMin < etaProgMin * 0.5)) etaGpsMin = null;
    return { ...f, etaProgMin, etaGpsMin, porParadas: !!naSeq };
  }, [sel, trajetoVisivel, desce, paradasLinha]);

  // Contexto de clima: chuva prevista perto do ponto nas próximas 2 h (previsão Open-Meteo).
  const avisoChuva = useMemo(() => {
    const hs: J[] = clima?.calculado?.proximasHoras?.slice(0, 3) ?? [];
    const h = hs.find((x) => (x.probabilidadeChuvaPct ?? 0) >= 60 || x.descricao?.icone === "chuva" || x.descricao?.icone === "tempestade");
    return h ? { hora: horaLocal(h.inicio), p: h.probabilidadeChuvaPct, texto: h.descricao?.texto } : null;
  }, [clima]);

  // ---------- cabeçalho do painel (visível mesmo recolhido) ----------
  const cabecalho = linha && seguindo && sel && falta ? (
    <div style={{ padding: "0 20px 14px" }}>
      <div className="row" style={{ alignItems: "flex-end" }}>
        <div style={{ minWidth: 0, flex: 1 }}>
          {etaFinal(falta) != null ? (
            <div className="eta appear" aria-live="polite"><span className="n num"><NumeroRolante valor={eta(etaFinal(falta)!)} /></span><span className="u">min</span></div>
          ) : <div className="t-title" aria-live="polite">{dec1(falta.km)} km</div>}
          <div className="t-head" style={{ marginTop: 4 }}>{etaFinal(falta) != null ? `Chega em ${falta.destino} às ${horaChegada(etaFinal(falta)!)}` : `Até ${falta.destino}`}</div>
        </div>
        <span className={`line-badge lg${ehBrt ? " brt" : ""}`} aria-label={`Linha ${linha}`}>{linha}</span>
      </div>
      <div style={{ marginTop: 8 }}><LastUpdated em={sel.em} fonte="GPS SMTR" velhoS={60} /></div>
    </div>
  ) : !ponto && linha ? (
    <div className="list-item" style={{ padding: "0 20px 12px", border: 0, minHeight: 0, gap: 12 }}>
      <span className={`line-badge lg${ehBrt ? " brt" : ""}`}>{linha}</span>
      <div className="main">
        <div className="t-title">Linha {linha}</div>
        <div className="t-cap">{sentidoValido ? `→ ${sentidoValido} · ` : ""}{!veiculos ? "Carregando veículos…" : `${lista.length} ${lista.length === 1 ? "veículo" : "veículos"} com GPS agora`}</div>
      </div>
      <button className="btn btn-icon" onClick={limpar} aria-label="Fechar linha"><X /></button>
    </div>
  ) : !ponto ? (
    <div style={{ padding: "0 20px 12px" }}>
      <div className="t-title">{tipo === "sppo" ? "Qual ônibus você pega?" : "Onde você vai embarcar?"}</div>
      <div className="t-cap" style={{ marginTop: 2 }}>{tipo === "sppo" ? "Busque pelo número da linha ou pela parada." : "Escolha uma estação de BRT ou parada de ônibus."}</div>
    </div>
  ) : linha ? (
    <div style={{ padding: "0 20px 14px" }}>
      <div className="row" style={{ alignItems: "flex-end" }}>
        <div style={{ minWidth: 0, flex: 1 }}>
          {!chegada ? <Skel h={48} w={140} /> : esperaDest != null && viagem?.escolhida ? (
            <div className="eta appear" aria-live="polite"><span className="n num"><NumeroRolante valor={eta(esperaDest + viagem.escolhida.min)} /></span><span className="u">min</span></div>
          ) : prox ? (
            <div className="eta appear" aria-live="polite"><span className="n num"><NumeroRolante valor={eta(prox.etaMin)} /></span><span className="u">min</span></div>
          ) : saida?.proximaMin != null ? (
            <div className="eta appear" aria-live="polite"><span className="n num"><NumeroRolante valor={Math.max(0, Math.round(saida.proximaMin))} /></span><span className="u">min</span></div>
          ) : saida?.intervaloMin != null ? (
            <div className="t-title" aria-live="polite">Sai a cada {Math.round(saida.intervaloMin)} min</div>
          ) : <div className="t-title" aria-live="polite">Sem estimativa agora</div>}
          <div className="t-head" style={{ marginTop: 4 }}>{esperaDest != null && viagem?.escolhida ? `Chega em ${viagem.escolhida.nome} às ${horaChegada(esperaDest + viagem.escolhida.min)}`
            : prox ? `Chega em ${ponto.nome}${sentidoValido ? ` → ${sentidoValido}` : ""}` : saida ? textoSaida(saida, ponto.nome) : `Nenhum veículo ${sentidoValido ? "neste sentido" : "da linha"} se aproximando de ${ponto.nome}`}</div>
          {prox && <div className="t-meta eta-fonte">Estimativa {METODO_TEXTO[prox.metodo] ?? "experimental"}{prox.idadeGpsMin != null ? ` · GPS há ${prox.idadeGpsMin < 1 ? "menos de 1 min" : `${Math.round(prox.idadeGpsMin)} min`}` : ""} · pode variar ±{Math.max(1, Math.round(prox.etaMin * 0.25))} min</div>}
          {saiaEm != null && <div key={saiaEm <= 1 ? "ja" : "depois"} className={`saia${saiaEm <= 1 ? " ja pulso-uma" : ""}`}>{alcancavel?.proximo ? "Não dá tempo para este. " : ""}{saiaEm <= 1 ? "Saia agora" : `Saia em ${eta(saiaEm)} min`}{alcancavel?.proximo ? ` para pegar o de ${eta(alcancavel.espera)} min` : ""} · {eta(caminhadaMin!)} min a pé</div>}
        </div>
        <div className="cab-dir">
          <button className={`fav${ehFavorito ? " on" : ""}`} onPointerDown={(e) => e.stopPropagation()} onClick={alternarFavorito} aria-pressed={ehFavorito} aria-label={ehFavorito ? "Remover dos favoritos" : "Salvar trajeto nos favoritos"}><Star aria-hidden /></button>
          <span className={`line-badge lg${ehBrt ? " brt" : ""}`} aria-label={`Linha ${linha}`}>{linha}</span>
        </div>
      </div>
      <div style={{ marginTop: 8 }}><LastUpdated em={veiculos?.em} fonte="GPS SMTR" velhoS={45} /></div>
      <AvisarChegada linha={linha} ponto={ponto} sentido={sentidoValido ?? null} etaMin={prox?.etaMin ?? null} />
    </div>
  ) : (
    <div className="list-item" style={{ padding: "0 20px 12px", border: 0, minHeight: 0, gap: 12 }}>
      <span className={`ico ${ponto.tipo}`}><IconePonto p={ponto} /></span>
      <div className="main">
        <div className="t-title" style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{nomeParada(ponto.nome).nome}</div>
        <div className="t-cap">{[nomeParada(ponto.nome).sub, rotuloTipo(ponto)].filter(Boolean).join(" · ")}</div>
        {resumoFixas && (
          <ul className="fixas" aria-live="polite" aria-label="Linhas fixadas">
            {resumoFixas.map((r) => (
              <li key={`${r.modo}:${r.linha}`}>
                <button onPointerDown={(e) => e.stopPropagation()} onClick={() => acompanhar(r.linha, null, r.modo)} aria-label={`Acompanhar linha ${r.linha}`}>
                  <span className={`line-badge${r.modo === "BRT" ? " brt" : ""}`}>{r.linha}</span>
                  <span className="num">{r.carregando ? "…" : r.erro ? "sem dado" : r.prox ? `${eta(r.prox.etaMin)} min` : "nenhum vindo"}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <button className="btn btn-icon" onClick={limpar} aria-label="Fechar estação"><X /></button>
    </div>
  );

  return (
    <div className="mob">
      <TransitMap ponto={ponto} veiculos={mapaFixas ? mapaFixas.veiculos : veiculosMapaVis} veiculoSel={veiculoSel} eu={eu}
        onVeiculo={(id) => { setVeiculoSel(id); if (id) setNivel((n) => (n === 0 ? 1 : n)); }}
        onEstacao={(id) => {
          const e = ESTACOES.find((x) => x.id === id);
          if (e) escolherPonto({ id: e.id, nome: e.nome, tipo: e.tipo as "estacao" | "terminal", fonte: "brt", lat: e.lat, lng: e.lng, corredor: e.corredor });
        }}
        pad={{ bottom: desktop.current ? 0 : padB, left: desktop.current ? ladoEsq.current : 0 }}
        trajetos={mapaFixas ? mapaFixas.trajetos : trajetoVisivel}
        debug={debug && sel ? { gps: [sel.lng, sel.lat], proj: sel.projecao ?? null, shapeId: sel.shapeId ?? null } : null}
        enquadrarChave={`${ponto?.id ?? ""}|${linha ?? ""}`}
        seguir={seguindo && !!sel} recentrar={recentrar} />

      {seguindo && sel && <DialSeguindo v={sel} falta={falta} onParar={() => setSeguindo(false)} onCentrar={() => setRecentrar((n) => n + 1)} />}

      <div className="map-top">
        <button className="map-search" onClick={() => setBuscando(true)} aria-label="Pesquisar estação, terminal ou linha">
          <Search aria-hidden /><span>{ponto ? ponto.nome : linha ? `Linha ${linha}` : "Estação, terminal ou linha"}</span>
        </button>
        {(ponto || linha) && <button className="map-limpar" onClick={() => { setSeguindo(false); setVeiculoSelS(null); setDesce(null); limpar(); }} aria-label="Limpar pesquisa"><X /></button>}
        <button className={`map-fab${perto?.carregando ? " buscando" : ""}`} onClick={pertoDeMim} aria-label="Usar minha localização" aria-busy={!!perto?.carregando}><LocateFixed /></button>
      </div>
      {!ponto && !linha && (
        <div className="m-tipo" role="radiogroup" aria-label="Tipo de transporte">
          <button role="radio" aria-checked={tipo === "brt"} className={tipo === "brt" ? "on" : undefined} onClick={() => setTipo("brt")}><TrainFront aria-hidden /> BRT</button>
          <button role="radio" aria-checked={tipo === "sppo"} className={tipo === "sppo" ? "on" : undefined} onClick={() => setTipo("sppo")}><BusFront aria-hidden /> Ônibus municipais</button>
        </div>
      )}

      <BottomSheet resumo={ponto && linha ? 190 : 150} nivel={nivel} setNivel={setNivel} onAltura={setPadB} cabecalho={cabecalho}>
        {sel && <VeiculoCard v={sel} ponto={ponto} chegada={chegada} falta={falta} seguindo={seguindo} onSeguir={() => { setSeguindo((x) => !x); setNivel(0); }} onFechar={() => setVeiculoSel(null)} />}
        {sel && debug && <PainelDebug v={sel} />}

        {!ponto && linha && (
          <>
            {sentidos.length > 1 && <SeletorSentido sentidos={sentidos} valor={sentidoValido} onChange={setSentido} />}
            <span className="t-label">Onde você vai embarcar?</span>
            <p className="t-cap" style={{ margin: "6px 0 12px" }}>Escolha a estação ou parada para ver a chegada estimada desta linha.</p>
            <button className="btn btn-primary" style={{ width: "100%" }} onClick={pertoDeMim} disabled={!trajeto || !!perto?.carregando}><LocateFixed aria-hidden /> {perto?.carregando ? "Procurando o trajeto…" : "Embarcar perto de mim"}</button>
            {!trajeto && <p className="t-meta" style={{ marginTop: 6 }}>Carregando o trajeto oficial da linha…</p>}
            {perto?.erro && <p className="t-cap" role="alert">{perto.erro}</p>}
            {perto?.longe && <p className="t-cap" role="alert">O trajeto desta linha passa a mais de {fmtDist(perto.longe / 1000)} de você. Escolha uma estação ou parada.</p>}
            <button className="btn btn-ghost" style={{ width: "100%", marginTop: 10 }} onClick={() => setBuscando(true)}><Search aria-hidden /> Escolher estação ou parada</button>
            {veiculos?.erro && <ErrorState texto="Não foi possível obter dados atualizados desta linha." />}
            {veiculos && !veiculos.erro && !lista.length && <EmptyState icone={BusFront} titulo="Nenhum veículo desta linha com GPS agora." texto="A localização pode voltar em instantes." />}
            {veiculos?.operacao && <div style={{ marginTop: 18 }}><Operacao op={veiculos.operacao} sentido={sentidoValido} /></div>}
            <div style={{ marginTop: 14 }}><LastUpdated em={veiculos?.em} fonte="GPS SMTR" velhoS={45} /></div>
          </>
        )}

        {!ponto && !linha && <Novidade />}
        {!ponto && !linha && favoritos.length > 0 && (
          <div className="favoritos">
            <span className="t-label">Seus trajetos</span>
            <div className="fav-lista">
              {favoritos.map((f) => (
                <button key={f.id} className="fav-item" onClick={() => abrirFavorito(f)}>
                  <span className={`line-badge${f.modo === "BRT" ? " brt" : ""}`}>{f.linha}</span>
                  <span><b>{f.ponto.nome}</b>{f.sentido && <small>→ {f.sentido}</small>}</span>
                </button>
              ))}
            </div>
          </div>
        )}
        {!ponto && !linha && (
          <>
            <button className="btn btn-primary" style={{ width: "100%" }} onClick={() => setBuscando(true)}><Search aria-hidden /> {tipo === "brt" ? "Pesquisar estação ou terminal" : "Pesquisar parada ou linha de ônibus"}</button>
            {!perto && <button className="btn btn-ghost" style={{ width: "100%", marginTop: 10 }} onClick={pertoDeMim}><LocateFixed aria-hidden /> {tipo === "brt" ? "Estações perto de mim" : "Paradas perto de mim"}</button>}
            {perto?.carregando && <div style={{ marginTop: 16, display: "grid", gap: 12 }}><Skel h={52} /><Skel h={52} /></div>}
            {perto?.erro && <p className="t-cap" role="alert">{perto.erro}</p>}
            {perto?.estacoes && (
              <div className="section">
                <span className="t-label">Perto de você</span>
                {perto.estacoes.length + perto.paradas.length === 0 ? <EmptyState titulo="Nenhuma estação por perto." texto="Pesquise pelo nome da estação ou terminal." /> : (
                  <ul className="list">
                    {[...perto.estacoes.map((e: J) => ({ ...e, fonte: "brt" })), ...perto.paradas.slice(0, 3).map((p: J) => ({ ...p, tipo: "parada", fonte: "sppo" }))].map((p: J) => (
                      <li key={p.id}><button className="list-item" onClick={() => escolherPonto(p as Ponto)}>
                        <span className={`ico ${p.tipo}`}><IconePonto p={p as Ponto} /></span>
                        <span className="main"><div className="t-head">{p.nome}</div><div className="t-cap">{rotuloTipo(p as Ponto)}</div></span>
                        <span className="t-cap num">{fmtDist(p.distanciaM / 1000)}</span>
                      </button></li>
                    ))}
                  </ul>
                )}
              </div>
            )}
            <Recentes onEscolher={escolherPonto} />
          </>
        )}

        {ponto && !linha && <Estacao ponto={ponto} info={info} onLinha={acompanhar} fixas={fixas} onFixar={alternarFixa} />}

        {ponto && linha && (
          <>
            {sentidos.length > 1 && <SeletorSentido sentidos={sentidos} valor={sentidoValido} onChange={setSentido} />}
            {viagem && <Destino v={viagem} valor={desce} onChange={setDesce} espera={prox ? prox.etaMin : saida?.proximaMin ?? null} />}
            {chegadas.length > 1 && (
              <div className="t-cap" style={{ marginBottom: 12 }}>
                Depois: {chegadas.slice(1, 3).map((c: J) => `${eta(c.etaMin)} min`).join(" · ")}
              </div>
            )}
            {avisoChuva && (
              <div className="notice appear" style={{ marginBottom: 12 }}>
                <CloudRain className="sev-info" aria-hidden />
                <div><div className="t-head">{avisoChuva.texto ?? "Chuva"} prevista perto de {ponto.nome}</div>
                  <div className="t-cap">Por volta das {avisoChuva.hora}{avisoChuva.p != null ? ` · ${avisoChuva.p}% de chance` : ""} · previsão Open-Meteo</div></div>
              </div>
            )}
            <span className="t-label">Veículos da linha</span>
            {!veiculos ? <div style={{ display: "grid", gap: 12, marginTop: 10 }}><Skel h={52} /><Skel h={52} /></div>
              : veiculos.erro ? <ErrorState texto="Não foi possível obter dados atualizados desta linha." />
              : !lista.length ? <EmptyState icone={BusFront} titulo="Nenhum veículo desta linha com GPS agora." texto="A localização pode voltar em instantes." />
              : (
                <ul className="list">
                  {lista.map((v): J => ({ ...v, k: distKm(ponto, { lat: v.lat, lng: v.lng }) })).sort((a, b) => a.k - b.k).slice(0, 3).map((v) => (
                    <li key={v.id}><button className="list-item" onClick={() => { setVeiculoSel(v.id); setNivel(1); }} aria-label={`Veículo ${v.veiculo}, a ${fmtDist(v.k)}`}>
                      <span className="ico" style={{ color: v.fonte === "brt" ? "var(--text)" : "var(--text-2)" }}><BusFront aria-hidden /></span>
                      <span className="main">
                        <div className="t-head num">{fmtDist(v.k)} <span className="t-cap">de {ponto.nome}</span></div>
                        <div className="t-cap">{v.destino ? `Sentido ${v.destino} · ` : ""}Veículo {v.veiculo}</div>
                      </span>
                      <span style={{ textAlign: "right" }}>
                        <div className="t-head num">{v.parado ? "Parado" : `${v.velocidadeKmh} km/h`}</div>
                        <div className="t-meta">{ha(v.em)}</div>
                      </span>
                    </button></li>
                  ))}
                </ul>
              )}
            {veiculos?.resumo && (veiculos.resumo.OFF_ROUTE + veiculos.resumo.UNCERTAIN + veiculos.resumo.STALE) > 0 && (
              <p className="t-meta" style={{ marginTop: 8 }}>
                Comparado ao trajeto oficial: {[
                  veiculos.resumo.OFF_ROUTE && `${veiculos.resumo.OFF_ROUTE} fora do trajeto`,
                  veiculos.resumo.UNCERTAIN && `${veiculos.resumo.UNCERTAIN} com posição incerta`,
                  veiculos.resumo.STALE && `${veiculos.resumo.STALE} sem atualização recente`,
                ].filter(Boolean).join(" · ")}.
              </p>
            )}
            {/* o que é secundário fica recolhido: o painel abre só com chegada, sentido e veículos */}
            <details className="mais-linha">
              <summary>Mais sobre a linha</summary>
              {veiculos?.operacao && <Operacao op={veiculos.operacao} sentido={sentidoValido} />}
              <div className="section">
                <span className="t-label">Velocidade na região</span>
                <Rua rua={rua} />
              </div>
            </details>
            <div className="row" style={{ marginTop: 20, gap: 10 }}>
              <button className="btn btn-ghost" style={{ flex: 1 }} onClick={() => acompanhar(null)}>Trocar linha</button>
              <button className="btn btn-ghost" style={{ flex: 1 }} onClick={limpar}>Encerrar</button>
            </div>
            <p className="t-meta" style={{ marginTop: 16 }}>
              <Info size={12} aria-hidden style={{ verticalAlign: "-2px" }} /> Chegada estimada pelo Monitora, não é horário oficial. <a href="/mais" style={{ textDecoration: "underline" }}>Como calculamos</a>
            </p>
          </>
        )}
      </BottomSheet>

      {buscando && <TransitSearch modoInicial={tipo} onModo={setTipo} onEscolher={escolherPonto} onLinha={escolherLinha} comLinhas onFechar={() => setBuscando(false)} />}
    </div>
  );
}

function SeletorSentido({ sentidos, valor, onChange }: { sentidos: string[]; valor: string | null; onChange: (s: string | null) => void }) {
  return (
    <div style={{ marginBottom: 16 }}>
      <div className="sentidos sentidos-pill" role="radiogroup" aria-label="Sentido da linha">
        {sentidos.map((d) => (
          <button key={d} role="radio" aria-checked={valor === d} className={`sentido${valor === d ? " on" : ""}`} onClick={() => onChange(valor === d ? null : d)}>
            <span aria-hidden>→</span> {d}
          </button>
        ))}
      </div>
    </div>
  );
}

function BotaoFixar({ f, fixas, onFixar }: { f: Fixa; fixas: Fixa[]; onFixar: (f: Fixa) => void }) {
  const on = fixas.some((x) => x.linha === f.linha && x.modo === f.modo);
  const cheio = !on && fixas.length >= MAX_FIXAS;
  return (
    <button className={`fixar${on ? " on" : ""}`} onClick={() => onFixar(f)} disabled={cheio} aria-pressed={on}
      aria-label={on ? `Desafixar linha ${f.linha}` : cheio ? `Limite de ${MAX_FIXAS} linhas fixadas` : `Fixar linha ${f.linha} neste ponto`}
      title={cheio ? `Até ${MAX_FIXAS} linhas por ponto` : undefined}><Pin aria-hidden /></button>
  );
}

function Estacao({ ponto, info, onLinha, fixas, onFixar }: { ponto: Ponto; info: J | null; onLinha: (l: string, destino?: string | null, modo?: "BRT" | "BUS" | null) => void; fixas: Fixa[]; onFixar: (f: Fixa) => void }) {
  const brt = ponto.fonte === "brt";
  // parada de ônibus: linhas vistas agora (GPS) + linhas cujo trajeto oficial passa aqui (programada)
  const linhas: J[] = useMemo(() => {
    if (brt) return info?.oficial?.linhas ?? [];
    const m = new Map<string, J>();
    for (const l of (info?.observado ?? []) as J[]) {
      const modo = l.fonte === "brt" ? "BRT" : "BUS";
      m.set(`${modo}:${l.linha}`, { linha: String(l.linha), modo, destinos: l.destinos ?? [], veiculos: l.veiculos, vista: true });
    }
    for (const l of (info?.programado?.linhas ?? []) as J[]) {
      const k = `BUS:${l.linha}`, ja = m.get(k);
      if (ja) ja.destinos = [...new Set([...(ja.destinos as string[]), ...l.destinos])];
      else m.set(k, { linha: String(l.linha), modo: "BUS", destinos: l.destinos ?? [], vista: false });
    }
    const fx = (l: J) => fixas.some((f) => f.linha === l.linha && f.modo === l.modo) ? 0 : 1;
    return [...m.values()].sort((a, b) => fx(a) - fx(b) || Number(b.vista) - Number(a.vista) || a.linha.localeCompare(b.linha, "pt-BR", { numeric: true }));
  }, [brt, info, fixas]);
  const proximos: J[] = info?.calculado?.proximos ?? [];
  if (!info) return <div style={{ display: "grid", gap: 12 }} aria-busy="true"><Skel h={18} w={140} /><Skel h={60} /><Skel h={60} /></div>;
  if (info.erro) return <ErrorState texto={brt ? "Não foi possível carregar esta estação agora." : "Não foi possível carregar esta parada agora."} />;
  return (
    <div className="appear">
      {brt && (
        <>
          <span className="t-label">Próximos BRTs</span>
          {!proximos.length ? (
            <p className="t-cap" style={{ margin: "8px 0 0" }}>Nenhum BRT se aproximando desta estação agora.</p>
          ) : (
            <ul className="list">
              {proximos.slice(0, 6).map((p) => (
                <li key={p.linha + p.veiculo}><button className="list-item" onClick={() => onLinha(p.linha, p.destino ?? null, "BRT")} aria-label={`Acompanhar BRT da linha ${p.linha}${p.destino ? `, sentido ${p.destino}` : ""}, chega em cerca de ${eta(p.etaMin)} minutos`}>
                  <span className="line-badge brt">{p.linha}</span>
                  <span className="main"><div className="t-head">{p.destino ? `→ ${p.destino}` : `Linha ${p.linha}`}</div><div className="t-cap">a {fmtDist(p.distanciaM / 1000)} · GPS {ha(p.ultimaLeitura)}</div></span>
                  <span className="t-head num">{eta(p.etaMin)} min</span>
                  <ChevronRight size={18} aria-hidden style={{ color: "var(--text-3)" }} />
                </button></li>
              ))}
            </ul>
          )}
        </>
      )}
      <div className="section">
        <span className="t-label">{brt ? "Linhas que param aqui" : "Linhas nesta parada"}</span>
        <p className="t-cap" style={{ margin: "4px 0 8px" }}>Fixe até {MAX_FIXAS} linhas <Pin size={12} aria-hidden style={{ verticalAlign: "-1px" }} /> para ver a próxima de cada uma no topo.</p>
        {!linhas.length ? <p className="t-cap" style={{ margin: 0 }}>{brt ? "O GTFS oficial não lista linhas de BRT parando nesta estação." : "Nenhuma linha com GPS passou por aqui na última hora, e nenhum trajeto oficial passa a até 35 m deste ponto."}</p>
        : brt ? (
          <ul className="list">
            {linhas.map((l) => (
              <li key={l.linha} className="linha-est">
                <div className="row" style={{ gap: 10 }}>
                  <span className="line-badge brt">{l.linha}</span>
                  <div style={{ minWidth: 0, flex: 1 }}><div className="t-head">{l.nome}</div>
                    <div className="t-cap">{l.servico ?? "BRT"}{l.veiculosUltimaHora ? ` · ${l.veiculosUltimaHora} com GPS aqui na última hora` : ""}</div></div>
                  <BotaoFixar f={{ linha: String(l.linha), modo: "BRT" }} fixas={fixas} onFixar={onFixar} />
                </div>
                <div className="sentidos-mini">
                  {l.sentidos.map((d: string) => (
                    <button key={d} className="sentido mini" onClick={() => onLinha(l.linha, d, "BRT")} aria-label={`Acompanhar linha ${l.linha}, sentido ${d}`}><span aria-hidden>→</span> {d}</button>
                  ))}
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <ul className="list">
            {linhas.map((l) => (
              <li key={`${l.modo}:${l.linha}`} className="linha-parada">
                <button className="list-item" onClick={() => onLinha(l.linha, l.destinos?.[0] ?? null, l.modo)} aria-label={`Acompanhar linha ${l.linha}${l.destinos?.[0] ? `, sentido ${l.destinos[0]}` : ""}`}>
                  <span className={`line-badge${l.modo === "BRT" ? " brt" : ""}`}>{l.linha}</span>
                  <span className="main"><div className="t-head">{l.destinos?.length ? l.destinos.slice(0, 2).map((d: string) => `→ ${d}`).join(" · ") : `Linha ${l.linha}`}</div>
                    <div className="t-cap"><span className={`tag-${l.vista ? "vista" : "prog"}`}>{l.vista ? "vista agora" : "programada"}</span>{l.vista && l.veiculos ? ` · ${l.veiculos} veíc. na última hora` : ""}</div></span>
                </button>
                <BotaoFixar f={{ linha: l.linha, modo: l.modo }} fixas={fixas} onFixar={onFixar} />
              </li>
            ))}
          </ul>
        )}
        <p className="t-meta" style={{ marginTop: 10 }}>{brt ? "Lista oficial do GTFS da SMTR (paradas programadas)." : "Vista agora: GPS perto deste ponto na última hora. Programada (EXPERIMENTAL): trajeto oficial passa a até 35 m; passar perto não garante parar."}</p>
      </div>
      <div style={{ marginTop: 14 }}><LastUpdated em={info.em} fonte={brt ? "GTFS + GPS SMTR" : "GPS SMTR"} velhoS={60} /></div>
    </div>
  );
}

/** Diagnóstico do veículo selecionado (modo debug): tudo que explica por que ele está onde está. */
function PainelDebug({ v }: { v: J }) {
  const linhas: [string, unknown][] = [
    ["vehicle_id", v.veiculo], ["mode", v.modo], ["route", v.linha], ["route_id", v.routeId], ["trip_id", v.tripId], ["shape_id (GPS)", v.shapeIdGps],
    ["associação", v.associacao], ["shape usado", v.shapeId], ["destino", v.destino], ["sentido", v.sentido],
    ["lat, lng", `${v.lat}, ${v.lng}`], ["velocidade", `${v.velocidadeKmh} km/h`], ["rumo GPS", v.rumo == null ? "—" : `${v.rumo}° (${v.rumoOrigem})`],
    ["rumo do trecho", v.rumoTrecho == null ? "—" : `${v.rumoTrecho}° (trecho ${v.trecho})`], ["Δ rumo", v.headingDeltaDeg == null ? "—" : `${v.headingDeltaDeg}°`],
    ["distância ao shape", v.distanciaTrajetoM == null ? "—" : `${v.distanciaTrajetoM} m`], ["estado", `${v.routeState} (${v.confidence})`], ["motivo", v.motivo],
    ["GPS em", new Date(v.em).toLocaleTimeString("pt-BR")], ["idade", `${v.idadeS} s`], ["ignição desligada", v.ignicaoDesligada == null ? "—" : String(v.ignicaoDesligada)],
  ];
  return (
    <details className="debug" open>
      <summary className="t-label">Diagnóstico</summary>
      <dl>{linhas.map(([k, val]) => <div key={k}><dt>{k}</dt><dd>{val == null || val === "" ? "—" : String(val)}</dd></div>)}</dl>
      <p className="t-meta">Mapa: ponto vermelho = GPS real; ponto teal = projeção no shape; tracejado = distância; amarelo = shape usado.</p>
    </details>
  );
}

function VeiculoCard({ v, ponto, chegada, falta, seguindo, onSeguir, onFechar }: { v: J; ponto: Ponto | null; chegada: J | null; falta: Falta | null; seguindo: boolean; onSeguir: () => void; onFechar: () => void }) {
  const c = (chegada?.calculado?.chegadas ?? []).find((x: J) => `${x.fonte}:${x.veiculo}` === v.id);
  return (
    <div className="surface appear" style={{ padding: 16, marginBottom: 16 }} role="dialog" aria-label={`Veículo da linha ${v.linha}`}>
      <div className="row">
        <span className={`line-badge${v.fonte === "brt" ? " brt" : ""}`}>{v.linha}</span>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div className="t-head">{v.destino ? `Sentido ${v.destino}` : v.fonte === "brt" ? "BRT" : "Ônibus"}</div>
          <div className="t-cap">Veículo {v.veiculo}</div>
        </div>
        <button className="btn btn-icon" onClick={onFechar} aria-label="Fechar"><X /></button>
      </div>
      <div className="row" style={{ marginTop: 14, gap: 20 }}>
        {c && ponto && <div><div className="t-hero num" style={{ fontSize: 32 }}>{eta(c.etaMin)} min</div><div className="t-cap">até {ponto.nome}</div></div>}
        <div><div className="t-head num"><Gauge size={14} aria-hidden style={{ verticalAlign: "-2px" }} /> {v.parado ? "Parado" : `${v.velocidadeKmh} km/h`}</div>
          {ponto && <div className="t-cap">{fmtDist(distKm(ponto, { lat: v.lat, lng: v.lng }))} de {ponto.nome}</div>}</div>
      </div>
      {falta && (
        <div className="viagem" aria-label={`Faltam ${dec1(falta.km)} km até ${falta.destino}`}>
          <div className="viagem-barra" aria-hidden><i style={{ transform: `scaleX(${falta.pct.toFixed(3)})` }} /><span style={{ transform: `translateX(${Math.round(falta.pct * 100)}%)` }}><b /></span></div>
          <div className="t-cap">Faltam <b className="num">{dec1(falta.km)} km</b> até {falta.destino} · {Math.round(falta.pct * 100)}% do trajeto</div>
          {(falta.etaGpsMin != null || falta.etaProgMin != null) && (
            <div className="t-cap">Chegada ao terminal: {[
              falta.etaGpsMin != null && <span key="g"><b className="num">{eta(falta.etaGpsMin)} min</b> pelo ritmo atual (GPS)</span>,
              falta.etaProgMin != null && <span key="p"><b className="num">{eta(falta.etaProgMin)} min</b> pelo programado</span>,
            ].filter(Boolean).reduce((acc: React.ReactNode[], x, i) => (i ? [...acc, " · ", x] : [x]), [])}</div>
          )}
        </div>
      )}
      {v.viagem?.proximas?.length > 0 && (
        <div className="proximas">
          <div className="t-label">Próximas estações</div>
          <ol>
            {(v.viagem.proximas as J[]).slice(0, 5).map((p, i) => (
              <li key={`${p.nome}${i}`}><span>{p.nome}</span><b className="num">{Math.max(1, Math.round(p.min))} min</b></li>
            ))}
          </ol>
          <p className="t-meta" style={{ margin: "4px 0 0" }}>Viagem oficial pelo GTFS-Realtime{v.viagem.inicio ? ` (saiu ${v.viagem.inicio.slice(0, 5)})` : ""}; tempos programados entre paradas.</p>
        </div>
      )}
      <button className={`btn ${seguindo ? "btn-ghost" : "btn-primary"}`} style={{ width: "100%", marginTop: 12 }} onClick={onSeguir} aria-pressed={seguindo}>
        <Navigation aria-hidden /> {seguindo ? "Parar de acompanhar" : "Acompanhar no mapa"}
      </button>
      <div style={{ marginTop: 10 }}><LastUpdated em={v.em} fonte="GPS SMTR" velhoS={60} /></div>
      {v.rumo === null && <div className="t-meta" style={{ marginTop: 6 }}>Direção indisponível para este veículo.</div>}
      {v.routeState === "OFF_ROUTE" && <div className="notice" style={{ marginTop: 10, boxShadow: "none", background: "var(--surface-2)" }}><span className="t-cap">Fora do trajeto esperado: a {fmtDist(v.distanciaTrajetoM / 1000)} do trajeto oficial. Mostramos a posição do GPS como veio.</span></div>}
      {v.routeState === "UNCERTAIN" && <div className="t-meta" style={{ marginTop: 6 }}>Posição incerta: {v.motivo}.</div>}
    </div>
  );
}

function Rua({ rua }: { rua: J | null }) {
  const t = rua?.calculado?.total;
  if (!rua) return <Skel h={44} />;
  if (rua.erro || t?.velocidadeMedia == null) return <p className="t-cap" style={{ margin: 0 }}>Sem ônibus suficientes por perto para estimar o ritmo da via.</p>;
  return (
    <div className="row">
      <Gauge size={20} aria-hidden style={{ color: "var(--text-2)" }} />
      <div><div className="t-head num">Ônibus a {Math.round(t.velocidadeMedia)} km/h em média</div>
        <div className="t-cap">{t.nVeiculos} veículos num raio de 400 m · últimos 15 min · indicador indireto, não é a velocidade dos carros</div></div>
    </div>
  );
}

function Recentes({ onEscolher }: { onEscolher: (p: Ponto) => void }) {
  const [r, setR] = useState<Ponto[]>([]);
  useEffect(() => { setR(ler<Ponto[]>(K_RECENTES, [])); }, []);
  if (!r.length) return null;
  return (
    <div className="section">
      <span className="t-label">Recentes</span>
      <ul className="list">
        {r.map((p) => (
          <li key={p.id}><button className="list-item" onClick={() => onEscolher(p)}>
            <span className="ico"><Clock aria-hidden /></span>
            <span className="main"><div className="t-head">{p.nome}</div><div className="t-cap">{rotuloTipo(p)}</div></span>
          </button></li>
        ))}
      </ul>
    </div>
  );
}

/** Busca especializada: BRT consulta SÓ o catálogo de estações/terminais; Ônibus consulta SÓ a camada de paradas. */
function TransitSearch({ modoInicial = "brt", onModo, onEscolher, onLinha, comLinhas, onFechar }: { modoInicial?: "brt" | "sppo"; onModo?: (m: "brt" | "sppo") => void; onEscolher: (p: Ponto) => void; onLinha: (l: string, modo: "BRT" | "BUS") => void; comLinhas: boolean; onFechar: () => void }) {
  const [q, setQ] = useState("");
  const [modo, setModoS] = useState<"brt" | "sppo">(modoInicial);
  const setModo = (m: "brt" | "sppo") => { setModoS(m); onModo?.(m); };
  const [res, setRes] = useState<J | null>(null);
  const ctrl = useRef<AbortController | null>(null);
  useEffect(() => {
    const termo = q.trim();
    if (termo.length < (/^\d/.test(termo) ? 1 : 2)) { setRes(null); return; }
    const t = setTimeout(async () => {
      ctrl.current?.abort(); ctrl.current = new AbortController();
      const sinal = ctrl.current.signal;
      // Busca única: linhas dos DOIS modos (BRT e ônibus), estações e paradas. A aba só decide a ordem dos grupos.
      const [e, pa, l] = await Promise.all([
        get(`/estacoes?q=${encodeURIComponent(termo)}&limite=30`, sinal),
        get(`/paradas?q=${encodeURIComponent(termo)}&limite=20`, sinal),
        comLinhas && termo.length <= 20 ? get(`/linhas?q=${encodeURIComponent(termo)}&limite=16`, sinal) : Promise.resolve(null),
      ]);
      if (e.cancelado || pa.cancelado) return;
      setRes({ erro: e.erro && pa.erro ? e.erro : undefined, estacoes: e.estacoes ?? [], paradas: pa.paradas ?? [], linhas: l?.linhas ?? [] });
    }, 160);
    return () => clearTimeout(t);
  }, [q]); // eslint-disable-line react-hooks/exhaustive-deps

  const estacoes: J[] = (res?.estacoes ?? []).filter((e: J) => e.tipo === "estacao");
  const terminais: J[] = (res?.estacoes ?? []).filter((e: J) => e.tipo === "terminal");
  const paradas: J[] = res?.paradas ?? [];
  // linhas dos dois modos; número igual ao digitado primeiro, e a aba escolhida desempata (mesmo número em BRT e ônibus fica lado a lado)
  const linhas: J[] = [...(res?.linhas ?? [])].sort((a: J, b: J) => {
    const t = q.trim().toUpperCase(), ra = a.linha === t ? 0 : 1, rb = b.linha === t ? 0 : 1;
    const ma = a.modo === (modo === "brt" ? "BRT" : "BUS") ? 0 : 1, mb = b.modo === (modo === "brt" ? "BRT" : "BUS") ? 0 : 1;
    return ra - rb || ma - mb;
  });
  const vazio = res && !res.erro && !linhas.length && !estacoes.length && !terminais.length && !paradas.length;

  const Item = ({ p, ponto }: { p: J; ponto: Ponto }) => (
    <li><button className="list-item" onClick={() => onEscolher(ponto)}>
      <span className={`ico ${ponto.tipo}`}><IconePonto p={ponto} /></span>
      <span className="main"><div className="t-head">{nomeParada(p.nome).nome}</div><div className="t-cap">{[nomeParada(p.nome).sub, rotuloTipo(ponto)].filter(Boolean).join(" · ")}</div></span>
    </button></li>
  );

  return (
    <SearchSheet titulo="Pesquisar linha, estação ou parada" placeholder={modo === "brt" ? "Linha, estação ou terminal (ex.: 22)" : "Linha ou parada (ex.: 474)"} q={q} setQ={setQ} onClose={onFechar}>
      <div className="chip-row" role="tablist" aria-label="Tipo de transporte" style={{ marginTop: 6 }}>
        <button role="tab" aria-selected={modo === "brt"} className={`chip${modo === "brt" ? " on" : ""}`} onClick={() => setModo("brt")}><TrainFront size={16} aria-hidden /> BRT</button>
        <button role="tab" aria-selected={modo === "sppo"} className={`chip${modo === "sppo" ? " on" : ""}`} onClick={() => setModo("sppo")}><BusFront size={16} aria-hidden /> Ônibus</button>
      </div>
      {!q.trim() ? (
        <EmptyState icone={MapPin} titulo={modo === "brt" ? "Digite a linha, a estação ou o terminal" : "Digite o número da linha ou o nome da parada"} texto={modo === "brt" ? "156 estações e terminais dos corredores Transoeste, Transcarioca, Transolímpica e Transbrasil." : "Paradas de ônibus municipais da Prefeitura."} />
      ) : !res ? (
        <div style={{ display: "grid", gap: 14, marginTop: 16 }}>{[0, 1, 2].map((i) => <Skel key={i} h={44} />)}</div>
      ) : res.erro ? <ErrorState texto="Não foi possível pesquisar agora." />
      : vazio ? <EmptyState titulo="Nada encontrado." texto="Tente o número da linha (só aparece com veículo transmitindo GPS agora), o nome da estação ou o da parada." />
      : (
        <>
          {linhas.length > 0 && <><div className="t-label group-label">Linhas</div><ul className="list">{linhas.map((l) => (
            <li key={l.modo + l.linha}><button className="list-item" onClick={() => onLinha(l.linha, l.modo)} aria-label={`Linha ${l.linha}${l.nome ? `, ${l.nome}` : ""}, ${l.veiculosAgora} veículos agora`}>
              <span className={`line-badge${l.modo === "BRT" ? " brt" : ""}`}>{l.linha}</span>
              <span className="main"><div className="t-head">{l.nome ?? (l.destinos.length ? l.destinos.join(" ↔ ") : `Linha ${l.linha}`)}</div><div className="t-cap">{l.modo === "BRT" ? (l.servico ? `BRT ${l.servico}` : "BRT") : "Ônibus"} · {l.veiculosAgora} {l.veiculosAgora === 1 ? "veículo" : "veículos"} com GPS agora</div></span>
              <ChevronRight size={18} aria-hidden style={{ color: "var(--text-3)" }} />
            </button></li>))}</ul></>}
          {modo === "brt" ? <>
          {estacoes.length > 0 && <><div className="t-label group-label">Estações de BRT</div><ul className="list">{estacoes.map((e) => <Item key={e.id} p={e} ponto={{ id: e.id, nome: e.nome, tipo: "estacao", fonte: "brt", lat: e.lat, lng: e.lng, corredor: e.corredor, status: e.status } as Ponto} />)}</ul></>}
          {terminais.length > 0 && <><div className="t-label group-label">Terminais</div><ul className="list">{terminais.map((e) => <Item key={e.id} p={e} ponto={{ id: e.id, nome: e.nome, tipo: "terminal", fonte: "brt", lat: e.lat, lng: e.lng, corredor: e.corredor, status: e.status } as Ponto} />)}</ul></>}
          {paradas.length > 0 && <><div className="t-label group-label">Paradas de ônibus</div><ul className="list">{paradas.map((p) => <Item key={p.id} p={p} ponto={{ id: p.id, nome: p.nome, tipo: "parada", fonte: "sppo", lat: p.lat, lng: p.lng, bairro: p.bairro, rua: p.rua }} />)}</ul></>}
          </> : <>
          {paradas.length > 0 && <><div className="t-label group-label">Paradas de ônibus</div><ul className="list">{paradas.map((p) => <Item key={p.id} p={p} ponto={{ id: p.id, nome: p.nome, tipo: "parada", fonte: "sppo", lat: p.lat, lng: p.lng, bairro: p.bairro, rua: p.rua }} />)}</ul></>}
          {estacoes.length > 0 && <><div className="t-label group-label">Estações de BRT</div><ul className="list">{estacoes.map((e) => <Item key={e.id} p={e} ponto={{ id: e.id, nome: e.nome, tipo: "estacao", fonte: "brt", lat: e.lat, lng: e.lng, corredor: e.corredor, status: e.status } as Ponto} />)}</ul></>}
          {terminais.length > 0 && <><div className="t-label group-label">Terminais</div><ul className="list">{terminais.map((e) => <Item key={e.id} p={e} ponto={{ id: e.id, nome: e.nome, tipo: "terminal", fonte: "brt", lat: e.lat, lng: e.lng, corredor: e.corredor, status: e.status } as Ponto} />)}</ul></>}
          </>}
        </>
      )}
    </SearchSheet>
  );
}

const dec1 = (x: number) => x.toLocaleString("pt-BR", { maximumFractionDigits: 1, minimumFractionDigits: x < 10 ? 1 : 0 });
const fmtIntervalo = (s: number) => s < 90 ? `${s} s` : `${Math.round(s / 60)} min`;

/** Operação da linha: PROGRAMADO (GTFS frequencies, fonte externa) × RODANDO AGORA (GPS, calculado). */
function Operacao({ op, sentido }: { op: J; sentido: string | null }) {
  const sentidos: J[] = (op.sentidos ?? []).filter((s: J) => !sentido || mesmoDestino(s.destino, sentido));
  if (!sentidos.length) return null;
  const hora = Number(new Intl.DateTimeFormat("pt-BR", { hour: "numeric", hour12: false, timeZone: "America/Sao_Paulo" }).format(new Date()));
  return (
    <section className="operacao" aria-label="Operação da linha agora">
      <span className="t-label">Operação agora{op.tipoDia ? ` · ${op.tipoDia}` : ""}</span>
      {sentidos.map((s: J) => {
        const p = s.programado, o = s.observado;
        const perfil: (number | null)[] = p?.perfil ?? [];
        const max = Math.max(1, ...perfil.map((x) => x ?? 0));
        return (
          <div className="op-sentido" key={s.sentido}>
            {sentidos.length > 1 && <div className="t-cap op-dest">→ {s.destino}</div>}
            <div className="op-nums">
              <div><span className="op-n num">{o.rodando}</span><span className="t-cap">rodando agora<br />no trajeto (GPS)</span></div>
              <div><span className="op-n num">{p?.intervaloS ? fmtIntervalo(p.intervaloS) : "—"}</span><span className="t-cap">{p?.intervaloS ? <>intervalo programado<br />{p.partidasPorHora}/h até {p.faixa?.fim}</> : <>sem partidas<br />programadas agora</>}</span></div>
              <div><span className={`op-n num${o.intervaloRealMin != null && p?.intervaloS && o.intervaloRealMin > (p.intervaloS / 60) * 1.5 ? " op-alerta" : ""}`}>{o.intervaloRealMin == null ? "—" : `${Math.max(1, Math.round(o.intervaloRealMin))} min`}</span><span className="t-cap">intervalo real<br />(GPS, mediana)</span></div>
              <div><span className="op-n num">{o.espacamentoMedioKm == null ? "—" : `${dec1(o.espacamentoMedioKm)} km`}</span><span className="t-cap">entre um ônibus<br />e outro (média)</span></div>
            </div>
            {perfil.some((x) => x != null) && (
              <div className="op-perfil" aria-label={`Partidas programadas por hora ao longo do dia; agora ${perfil[hora] ?? 0} por hora`}>
                {perfil.map((x, h) => <i key={h} className={h === hora ? "agora" : ""} style={{ height: `${x == null ? 0 : Math.max(6, (x / max) * 100)}%`, ["--i" as string]: h }} title={`${h}h: ${x ?? 0}/h`} />)}
                <div className="op-eixo t-meta"><span>0h</span><span>6h</span><span>12h</span><span>18h</span><span>23h</span></div>
              </div>
            )}
          </div>
        );
      })}
      <p className="t-meta" style={{ marginTop: 6 }}>Programado: GTFS da SMTR (frequencies.txt). Rodando: veículos com GPS casados ao trajeto oficial agora — garagem e sem sinal não contam.</p>
    </section>
  );
}

interface Falta { km: number; pct: number; destino: string; s: number; restM: number; etaProgMin: number | null; etaGpsMin?: number | null; porParadas?: boolean }
/** Calculado: quanto falta do trajeto oficial até o fim da viagem (só para veículo casado ao trajeto). */
function faltaDoTrajeto(v: J | null, trajetos: Trajeto[] | null | undefined, alvo?: { s: number; nome: string } | null): Falta | null {
  if (!v || (v.routeState !== "ON_ROUTE" && v.routeState !== "UNCERTAIN")) return null;
  const t = (trajetos ?? []).find((x) => x.shapeId && x.shapeId === v.shapeId);
  if (!t) return null;
  const acc = acumulado(t.coords), e = projetar(v.lat, v.lng, t.coords, acc);
  if (!e) return null;
  const total = acc[acc.length - 1];
  const ate = alvo && alvo.s > e.s ? alvo : null; // estação de descida ainda à frente
  const restM = (ate ? ate.s : total) - e.s;
  // ritmo programado: duração da viagem no GTFS distribuída ao longo do shape
  const etaProgMin = t.duracaoProgramadaS ? (restM / total) * t.duracaoProgramadaS / 60 : null;
  return { km: restM / 1000, pct: e.s / (ate ? ate.s : total), destino: ate ? ate.nome : t.destino, s: e.s, restM, etaProgMin };
}

/** Mostrador do acompanhamento: número da linha no centro, anel que esvazia até o destino final; bolinha × para parar. */
function DialSeguindo({ v, falta, onParar, onCentrar }: { v: J; falta: Falta | null; onParar: () => void; onCentrar: () => void }) {
  const R = 25, C = 2 * Math.PI * R, resta = falta ? 1 - falta.pct : null;
  return (
    <div className="dial-seg appear" role="status" aria-label={`Acompanhando linha ${v.linha}, veículo ${v.veiculo}${falta ? `; faltam ${dec1(falta.km)} km até ${falta.destino}` : ""}`}>
      <svg viewBox="0 0 64 64" aria-hidden>
        <circle cx="32" cy="32" r={R} className="trilha" />
        {resta != null && <circle cx="32" cy="32" r={R} className="resta" strokeDasharray={C} strokeDashoffset={C * (1 - resta)} />}
      </svg>
      <button className="centrar" onClick={onCentrar} aria-label="Centralizar no veículo" />
      <b className="num">{v.linha}</b>
      {v.idadeS > (v.fonte === "sppo" ? 60 : 90) ? <span className="km num sinal">sem sinal {Math.round(v.idadeS / 60)} min</span>
        : falta && <span className="km num">{etaFinal(falta) != null ? `${eta(etaFinal(falta)!)} min` : `${dec1(falta.km)} km`}</span>}
      <button className="parar" onClick={onParar} aria-label="Parar de acompanhar"><X aria-hidden /></button>
    </div>
  );
}

/** Estimativa até o terminal final: ritmo real do GPS quando já há 2+ min de progresso observado; senão o ritmo programado (GTFS). */
const etaFinal = (f: Falta) => f.etaGpsMin ?? f.etaProgMin ?? null;

interface Saida { destino: string; intervaloMin: number | null; desdeMin: number | null; proximaMin: number | null; aguardando: number }
/**
 * Estação de ORIGEM do sentido (início do trajeto oficial): estima a próxima saída.
 * - intervalo: programado (GTFS frequencies) para agora;
 * - última saída: o veículo do sentido mais próximo à frente da estação; minutos desde a saída = trecho percorrido no ritmo programado;
 * - próxima ≈ intervalo − minutos desde a última saída (estimativa do Monitora, não horário oficial).
 */
function proximaSaida(ponto: Ponto, trajetos: Trajeto[] | null | undefined, frota: J[], operacao: J | undefined): Saida | null {
  for (const t of trajetos ?? []) {
    const acc = acumulado(t.coords), e = projetar(ponto.lat, ponto.lng, t.coords, acc);
    if (!e || e.distM > 300 || e.s > 600) continue; // a estação não é o começo deste trajeto
    const total = acc[acc.length - 1];
    const op = (operacao?.sentidos ?? []).find((x: J) => mesmoDestino(x.destino, t.destino));
    const intervaloMin = op?.programado?.intervaloS ? op.programado.intervaloS / 60 : null;
    const aguardando = frota.filter((v) => distKm(ponto, { lat: v.lat, lng: v.lng }) < 0.3 && (v.parado || v.velocidadeKmh < 5) && (!v.destino || mesmoDestino(v.destino, t.destino))).length;
    let desdeMin: number | null = null;
    if (t.duracaoProgramadaS) {
      const ss = frota.filter((v) => v.shapeId === t.shapeId && (v.routeState === "ON_ROUTE" || v.routeState === "UNCERTAIN"))
        .map((v) => projetar(v.lat, v.lng, t.coords, acc)?.s).filter((x): x is number => x != null && x > e.s + 300);
      if (ss.length) desdeMin = ((Math.min(...ss) - e.s) / total) * t.duracaoProgramadaS / 60;
    }
    const proximaMin = intervaloMin != null && desdeMin != null && desdeMin < intervaloMin * 2 ? Math.max(0, intervaloMin - desdeMin) : null;
    return { destino: t.destino, intervaloMin, desdeMin, proximaMin, aguardando };
  }
  return null;
}
function textoSaida(s: Saida, nome: string) {
  const partes = [s.proximaMin != null ? `Próxima saída estimada de ${nome}` : `Saída de ${nome}`];
  if (s.desdeMin != null) partes.push(`último saiu há ${Math.max(1, Math.round(s.desdeMin))} min`);
  if (s.intervaloMin != null && s.proximaMin != null) partes.push(`a cada ${Math.round(s.intervaloMin)} min (programado)`);
  if (s.aguardando) partes.push(`${s.aguardando} ${s.aguardando === 1 ? "veículo aguardando" : "veículos aguardando"} no terminal`);
  return partes.join(" · ");
}

interface Viagem { opcoes: { id: string; nome: string; min: number | null; km: number }[]; escolhida: { id: string; nome: string; min: number } | null }
/**
 * Estações à frente da estação de embarque, no sentido escolhido, com o tempo de viagem até cada uma
 * (trecho ÷ comprimento do trajeto × duração programada da viagem no GTFS). Estimativa do Monitora.
 */
function viagemAte(ponto: Ponto | null, sentido: string | null, pl: J | null, desce: string | null): Viagem | null {
  if (!ponto || !pl?.trajetos?.length) return null;
  const cand = (pl.trajetos as J[]).filter((t) => !sentido || mesmoDestino(t.destino, sentido));
  for (const t of cand) {
    const embarque = (t.paradas as J[]).find((p) => p.id === ponto.id || p.nome === ponto.nome);
    if (!embarque) continue;
    const opcoes = (t.paradas as J[]).filter((p) => p.s > embarque.s + 100).map((p) => ({
      id: p.id as string, nome: p.nome as string, km: (p.s - embarque.s) / 1000,
      min: t.duracaoProgramadaS ? ((p.s - embarque.s) / t.total) * t.duracaoProgramadaS / 60 : null,
    }));
    if (!opcoes.length) continue;
    const e = opcoes.find((o) => o.id === desce);
    return { opcoes, escolhida: e && e.min != null ? { id: e.id, nome: e.nome, min: e.min } : null };
  }
  return null;
}
const horaChegada = (min: number) => new Date(Date.now() + min * 60_000).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" });

function Destino({ v, valor, onChange, espera }: { v: Viagem; valor: string | null; onChange: (id: string | null) => void; espera: number | null }) {
  const e = v.escolhida;
  return (
    <div className="destino">
      <label className="t-label" htmlFor="desce">Até onde você vai?</label>
      <div className="destino-sel">
        <select id="desce" value={valor ?? ""} onChange={(ev) => onChange(ev.target.value || null)}>
          <option value="">Escolha a estação de descida</option>
          {v.opcoes.map((o) => <option key={o.id} value={o.id}>{o.nome}{o.min != null ? ` · ${Math.max(1, Math.round(o.min))} min` : ""}</option>)}
        </select>
      </div>
      {e && <p className="t-meta" style={{ margin: "6px 2px 0" }}>{espera != null ? `${Math.max(1, Math.round(espera))} min de espera + ${Math.max(1, Math.round(e.min))} min de viagem (ritmo programado)` : "Sem estimativa de espera agora"}.</p>}
    </div>
  );
}

/** Chegadas na estação: pelo trajeto oficial (preferido) + linha reta (/chegada) para quem ficar de fora; ordenadas. */
/** GPS mais velho que isso não vira estimativa (mostrar como "agora" seria mentir). */
const ETA_GPS_MAX_MIN = 5;
/** Acima disso a estimativa é ruído; mostramos "sem estimativa". */
const ETA_MAX_MIN = 60;
const idadeMin = (em: string | number | null | undefined) => { const t = em == null ? NaN : typeof em === "number" ? em : Date.parse(em); return Number.isFinite(t) ? Math.max(0, (Date.now() - t) / 60000) : null; };
/** Desconta o tempo desde a leitura do GPS e descarta o que estiver velho ou longe demais. */
function corrigirIdade(c: J, jaDescontado = false): J | null {
  const idade = idadeMin(c.ultimaLeitura);
  if (idade != null && idade > ETA_GPS_MAX_MIN) return null;
  const etaMin = jaDescontado || idade == null ? c.etaMin : Math.max(0, c.etaMin - idade);
  if (etaMin == null || etaMin > ETA_MAX_MIN) return null;
  return { ...c, etaMin, idadeGpsMin: idade };
}
export const METODO_TEXTO: Record<string, string> = { paradas: "pela viagem oficial", trajeto: "pelo ritmo programado", "linha-reta": "em linha reta (aproximado)" };

function mesclarChegadas(ponto: Ponto | null, frota: J[], trajetos: Trajeto[] | null | undefined, linhaReta: J[]): J[] {
  if (!ponto) return linhaReta.map((c) => corrigirIdade({ ...c, metodo: "linha-reta" }, true)).filter(Boolean) as J[];
  const porId = new Map<string, J>(), avaliados = new Set<string>();
  for (const v of frota) {
    if (v.routeState !== "ON_ROUTE" && v.routeState !== "UNCERTAIN") continue;
    // 1) viagem oficial: a estação está na lista de próximas paradas
    const naSeq = (v.viagem?.proximas as J[] | undefined)?.find((p) => p.estacao === ponto.id || p.nome === ponto.nome);
    if (naSeq) { avaliados.add(v.id); porId.set(v.id, { fonte: v.fonte, veiculo: v.veiculo, etaMin: naSeq.min, ultimaLeitura: v.em, metodo: "paradas" }); continue; }
    // 2) trajeto oficial no ritmo programado
    const t = (trajetos ?? []).find((x) => x.shapeId && x.shapeId === v.shapeId);
    if (!t?.duracaoProgramadaS) continue;
    const acc = acumulado(t.coords), total = acc[acc.length - 1];
    const est = projetar(ponto.lat, ponto.lng, t.coords, acc), eu = projetar(v.lat, v.lng, t.coords, acc);
    if (!est || !eu || est.distM > 300) continue; // estação fora deste trajeto
    avaliados.add(v.id);
    if (eu.s > est.s + 50) continue; // já passou da estação
    porId.set(v.id, { fonte: v.fonte, veiculo: v.veiculo, etaMin: ((est.s - eu.s) / total) * t.duracaoProgramadaS / 60, ultimaLeitura: v.em, distanciaM: Math.round(est.s - eu.s), metodo: "trajeto" });
  }
  for (const c of linhaReta) { const id = `${c.fonte}:${c.veiculo}`; if (!porId.has(id) && !avaliados.has(id)) porId.set(id, { ...c, metodo: "linha-reta" }); }
  return [...porId.values()].map((c) => corrigirIdade(c, c.metodo === "linha-reta")).filter((c): c is J => c != null).sort((a, b) => a.etaMin - b.etaMin);
}

/** Aviso de novidade (ônibus municipais): no máximo 3 aparições, some com "Entendi" ou ×. Só no aparelho; nunca push. */
function Novidade() {
  const [ver, setVer] = useState(false);
  useEffect(() => {
    const n = ler<{ id: string; vistos: number; dispensado: boolean }>(K_NOVIDADE, { id: "sppo-2026", vistos: 0, dispensado: false });
    if (n.dispensado || n.vistos >= 3) return;
    gravar(K_NOVIDADE, { ...n, vistos: n.vistos + 1 });
    setVer(true);
  }, []);
  if (!ver) return null;
  const fechar = () => { gravar(K_NOVIDADE, { id: "sppo-2026", vistos: 3, dispensado: true }); setVer(false); };
  return (
    <div className="novidade sobe-leve" role="status">
      <BusFront aria-hidden />
      <div className="main">
        <div className="t-head">Novo: ônibus municipais</div>
        <div className="t-cap">Busque pelo número da linha e fixe até {MAX_FIXAS} linhas na sua parada.</div>
        <button className="btn btn-ghost novidade-ok" onClick={fechar}>Entendi</button>
      </div>
      <button className="btn btn-icon novidade-x" onClick={fechar} aria-label="Dispensar aviso"><X /></button>
    </div>
  );
}

/** Ponto virtual de embarque: o trecho do trajeto oficial (no sentido escolhido, se houver) mais perto da pessoa, até 5 km. */
function pontoNoTrajeto(eu: { lat: number; lng: number }, trajetos: Trajeto[] | null | undefined, modo: "BRT" | "BUS" | null): Ponto | { longeM: number } | null {
  let melhor: { lat: number; lng: number; distM: number } | null = null;
  for (const t of trajetos ?? []) { const e = projetar(eu.lat, eu.lng, t.coords); if (e && (!melhor || e.distM < melhor.distM)) melhor = e; }
  if (!melhor) return null;
  if (melhor.distM > 5000) return { longeM: melhor.distM };
  return {
    id: `gps:${melhor.lat.toFixed(5)},${melhor.lng.toFixed(5)}`, nome: "Trecho mais perto de você", tipo: "parada", fonte: modo === "BRT" ? "brt" : "sppo",
    lat: melhor.lat, lng: melhor.lng, rua: melhor.distM < 30 ? "Você está no trajeto" : `a ${fmtDist(melhor.distM / 1000)} de você, em linha reta`,
  };
}
