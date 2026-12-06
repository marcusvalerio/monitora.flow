/**
 * Catálogo oficial dos ônibus (GTFS SMTR, route_type ≠ 702), gerado por `npm run brt:atualizar` → src/data/onibus-catalogo.json.
 * Só no servidor (~2 MB). Shapes indexados por shape_id: o GPS dos ônibus informa o shape_id da viagem.
 */
import catalogo from "../data/onibus-catalogo.json";
import type { Coords } from "./trajeto";

const C = catalogo as unknown as {
  fonte: string; versaoGtfs: string | null; validoAte: string | null;
  linhas: Record<string, { routeId: string; nome: string; trajetos: { shapeId: string; sentido: number; destino: string; viagens: number }[] }>;
  shapes: Record<string, Coords>;
};
export const CATALOGO_ONIBUS = { fonte: C.fonte, versaoGtfs: C.versaoGtfs, validoAte: C.validoAte };
export function linhaOnibus(linha: string | null | undefined) { return C.linhas[(linha ?? "").trim().toUpperCase()] ?? null; }
export function shapeOnibus(id: string | null | undefined): Coords | null { return id ? C.shapes[id] ?? null : null; }
export function trajetosOnibus(linha: string) {
  return (linhaOnibus(linha)?.trajetos ?? []).filter((t) => C.shapes[t.shapeId]).map((t) => ({ ...t, coords: C.shapes[t.shapeId] }));
}

// ---------- linhas que PASSAM por um ponto, pelo trajeto oficial (shape) ----------
// Índice reverso shape → (linha, destino) e caixa de cada shape, montados uma vez por instância.
let indiceShapes: { shapeId: string; linha: string; destino: string; caixa: [number, number, number, number] }[] | null = null;
function indice() {
  if (indiceShapes) return indiceShapes;
  indiceShapes = [];
  for (const [linha, l] of Object.entries(C.linhas)) for (const t of l.trajetos) {
    const c = C.shapes[t.shapeId]; if (!c) continue;
    let a = Infinity, b = Infinity, d = -Infinity, e = -Infinity;
    for (const [x, y] of c) { if (x < a) a = x; if (y < b) b = y; if (x > d) d = x; if (y > e) e = y; }
    indiceShapes.push({ shapeId: t.shapeId, linha, destino: t.destino, caixa: [a, b, d, e] });
  }
  return indiceShapes;
}
/** Distância (m) do ponto ao segmento mais próximo da polilinha, em projeção local plana. */
function distanciaPolilinhaM(lat: number, lng: number, c: Coords) {
  const kx = 111320 * Math.cos((lat * Math.PI) / 180), ky = 110540;
  let melhor = Infinity;
  for (let i = 0; i < c.length - 1; i++) {
    const ax = (c[i][0] - lng) * kx, ay = (c[i][1] - lat) * ky, bx = (c[i + 1][0] - lng) * kx, by = (c[i + 1][1] - lat) * ky;
    const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
    const t = l2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / l2)) : 0;
    const d = Math.hypot(ax + t * dx, ay + t * dy);
    if (d < melhor) melhor = d;
  }
  return melhor;
}
/**
 * Linhas de ônibus cujo trajeto oficial (GTFS) passa a até `raioM` do ponto, com os destinos que passam ali.
 * EXPERIMENTAL / ESCOLHA DO SISTEMA: passar perto não garante parar (o GTFS não liga paradas a linhas aqui).
 */
export function linhasQuePassam(lat: number, lng: number, raioM = 35) {
  const g = 0.001 * (raioM / 100 + 1); // folga da caixa em graus
  const por = new Map<string, Set<string>>();
  for (const s of indice()) {
    const [a, b, d, e] = s.caixa;
    if (lng < a - g || lng > d + g || lat < b - g || lat > e + g) continue;
    if (distanciaPolilinhaM(lat, lng, C.shapes[s.shapeId]) > raioM) continue;
    (por.get(s.linha) ?? por.set(s.linha, new Set()).get(s.linha)!).add(s.destino);
  }
  return [...por].map(([linha, ds]) => ({ linha, destinos: [...ds] }))
    .sort((x, y) => x.linha.localeCompare(y.linha, "pt-BR", { numeric: true }));
}
