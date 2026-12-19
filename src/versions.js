// Versions: files named like "3D Crown Pedestal v1", "… v2", "… FINAL K4"
// are versions of one model. Worked out from the names only (nothing stored).
//
// versionInfo(name) -> { key, rank, label } or null when the name has no
// version mark. key = the name without the version mark and printer
// nickname, so every version of a model shares it. rank orders them
// (FINAL is always newest).
const PRINTERS = /^(k1|k4|5m)$/i
const SEP = /[\s_\-.]+/

export function versionInfo(name) {
  const parts = String(name || '').split(SEP).filter(Boolean)
  let rank = null
  let label = null
  const rest = []
  for (const p of parts) {
    const v = /^v(\d{1,3})$/i.exec(p)
    if (v) { const n = Number(v[1]); if (rank == null || n > rank) { rank = n; label = 'v' + n } continue }
    if (/^final$/i.test(p)) { rank = 10000; label = 'FINAL'; continue }
    rest.push(p)
  }
  if (rank == null) return null
  const key = rest.filter((p) => !PRINTERS.test(p)).join(' ').toLowerCase()
  return key ? { key, rank, label } : null
}

// Groups files (not in a set) into versions of the same model.
// Returns Map key -> files sorted newest version first.
export function versionGroups(files, dateOf) {
  const groups = new Map()
  for (const f of files) {
    if (f.setId) continue
    const v = versionInfo(f.name)
    if (!v) continue
    if (!groups.has(v.key)) groups.set(v.key, [])
    groups.get(v.key).push(f)
  }
  for (const [k, list] of groups) {
    if (list.length < 2) { groups.delete(k); continue }
    list.sort((a, b) => versionInfo(b.name).rank - versionInfo(a.name).rank || dateOf(b) - dateOf(a))
  }
  return groups
}
