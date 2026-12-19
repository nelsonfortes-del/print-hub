import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { versionInfo, versionGroups } from './versions.js'
import './printhub.css'
import { autoPlace, normalize } from './autosort'
import { grabDropped, fromPicker, expand } from './collect'
import { makeThumb, canThumb } from './thumbs'
import DuplicatesPage from './DuplicatesPage'
import { TrashPage, MacLinkPage, linkHealth } from './TrashAndLink'
import FilamentPage from './FilamentPage'
import GoneFromMac from './GoneFromMac'
import { useCardEntrance, useEntrance } from './motion'
import DesignSteps from './DesignSteps'
import {
  loadAll, saveFile, saveSet, saveDesign, deleteSet, saveProfile, deleteProfile, uploadFile, downloadUrl, thumbUrl, saveThumb, fetchStoredFile, deleteFiles, trashFiles, restoreFiles, emptyTrash, syncNow, markRemoved, reportProblem, changeFolder, moveToFolder,
} from './store'

// Print Hub: a catalog of 3D-print files with a print log per file, plus
// reusable printer and material profiles. Everything is saved to the
// database; the 3D files themselves go to online file storage, so every
// device sees the same library.

const CATS = ['Work', 'Personal']
const STATUSES = ['Idea', 'In design', 'Ready to print', 'In progress', 'Works', 'Done', 'Stalled']
const STATUS_COLOR = {
  Idea: '#5b7194', 'In design': '#9aadc9', 'Ready to print': '#5b9bff', 'In progress': '#f0b44c',
  Works: '#4cc38a', Done: '#4cc38a', Stalled: '#ff8370',
}
const EXTS = ['stl', '3mf', 'obj', 'step', 'stp', 'gcode', 'gco']
const SUPPORTS = ['None', 'Buildplate only', 'Everywhere']
const BLUE = 'var(--accent-text)'
const OK = '#4cc38a'
const FAIL = '#ff8370'
const GREY = '#5b7194'
const DRAFT_KEY = 'printhub.lastDraft'
const LOOSE = '__loose'

const fmtSize = (b) => (b > 1e6 ? (b / 1e6).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1e3)) + ' KB')
const fmtDate = (t) => new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
// A file's own date (last saved on the Mac); older entries fall back to when it was added
const fileDate = (f) => f.modified || f.added
// The hub's display title, or the file name when there's none
const shownName = (f) => f.title || f.name
// Splits "FLINT SORT CADDY - piece 2 - side strip" at its first separator
// (" - ", "_" or " (") after at least 6 characters: ['FLINT SORT CADDY', 'piece 2 - side strip'].
// Names without one come back as [null, name].
const splitName = (name) => {
  const m = /^(.{6,}?)(\s+[-\u2013\u2014]\s+|_|\s+(?=\())(.+)$/.exec(name)
  return m ? [m[1].trim(), m[3].trim()] : [null, name]
}
const NOT_SET_KEY = 'printhub-not-a-set'
const SORTS = { newest: 'Newest first', oldest: 'Oldest first', name: 'Name A–Z', added: 'Recently added' }
const SORT_KEY = 'printhub-sort'
// Status of a print file. Guessed from the name when it's added.
const STAGES = [['raw', 'Raw'], ['cleaned', 'Cleaned'], ['final', 'Final']]
const guessStage = (name) => (/final/i.test(name) ? 'final' : /clean/i.test(name) ? 'cleaned' : 'raw')
const fmtPrice = (n) => '$' + (Number.isInteger(n) ? n : n.toFixed(2))
const segStyle = (active, kind) => {
  if (!active) return undefined
  const c = kind === 'fail' ? '#c4432c' : kind === 'ok' ? '#23804f' : 'var(--accent)'
  return { background: c, borderColor: c, color: '#fff' }
}
const status = (f) => {
  const last = f.prints[0]
  if (!last) return { label: 'Not printed', dot: GREY }
  return last.result === 'Success' ? { label: 'Printed', dot: OK } : { label: 'Failed', dot: FAIL }
}
const uid = (p) => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
const fetchLibrary = () => loadAll()
const readDraft = () => { try { return JSON.parse(localStorage.getItem(DRAFT_KEY) || 'null') } catch { return null } }

export default function PrintHub() {
  const [load, setLoad] = useState({ state: 'loading', error: '' }) // loading | ready | error
  const [storage, setStorage] = useState('none')
  const [files, setFiles] = useState([])
  const [printers, setPrinters] = useState([])
  const [spools, setSpools] = useState([]) // filament inventory
  const [designs, setDesigns] = useState({}) // design steps per project id
  const [materials, setMaterials] = useState([])
  const [projects, setProjects] = useState([])
  const [removed, setRemoved] = useState([]) // Mac cleanup list
  const [trash, setTrash] = useState([])
  const [link, setLink] = useState(null) // Mac link: { seen, status, inbox, scanPending }
  const [macCheck, setMacCheck] = useState(null) // last 'Compare with my Mac' result
  const [selecting, setSelecting] = useState(false)
  const [picked, setPicked] = useState(() => new Set())
  const [draft, setDraft] = useState(() => ({ printer: '', material: 'PLA', nozzle: 215, bed: 60, supports: 'None', result: 'Success', ...(readDraft() || {}) }))
  const [uploading, setUploading] = useState({}) // file id -> percent

  const [view, setView] = useState('catalog')
  const [cat, setCat] = useState('All')
  const [sets, setSets] = useState([]) // multi-piece prints
  const [openSet, setOpenSet] = useState(null) // id of the set being viewed
  const [showPieces, setShowPieces] = useState(false) // list set pieces as single files too
  const [showVersions, setShowVersions] = useState(false) // list every version, not just the newest
  const [tag, setTag] = useState(null)
  const [project, setProject] = useState(null) // project id filter
  const [folder, setFolder] = useState(null) // folder inside the project: null = all, LOOSE = no folder
  const [editFolders, setEditFolders] = useState(false)
  const [q, setQ] = useState('')
  const [sort, setSort] = useState(() => { try { return SORTS[localStorage.getItem(SORT_KEY)] ? localStorage.getItem(SORT_KEY) : 'newest' } catch { return 'newest' } })
  useEffect(() => { try { localStorage.setItem(SORT_KEY, sort) } catch { /* private mode */ } }, [sort])
  const [sel, setSel] = useState(null)
  const [dragging, setDragging] = useState(false)
  const [toast, setToast] = useState(null)

  const fileRef = useRef(null)
  const folderRef = useRef(null)
  const toastTimer = useRef(null)
  const filesRef = useRef(files)
  useEffect(() => { filesRef.current = files }, [files])

  const showToast = useCallback((msg, ms = 2600) => {
    setToast(msg)
    clearTimeout(toastTimer.current)
    toastTimer.current = setTimeout(() => setToast(null), ms)
  }, [])
  const saveFailed = useCallback((e) => showToast(e?.message ? `Couldn't save: ${e.message}` : "Couldn't save. Check your connection."), [showToast])

  const apply = useCallback((data) => {
    setStorage(data.storage)
    setFiles(data.files)
    setSets(data.sets || [])
    setPrinters(data.printers)
    setMaterials(data.materials)
    setSpools(data.spools || [])
    setDesigns(data.designs || {})
    setProjects(data.projects || [])
    setRemoved(data.removed || [])
    setTrash(data.trash || [])
    setLink(data.link || null)
    setMacCheck(data.macCheck || null)
    setDraft((d) => (data.printers.some((p) => p.name === d.printer) ? d : { ...d, printer: data.printers[0]?.name || '' }))
    setLoad({ state: 'ready', error: '' })
  }, [])
  const fail = useCallback((e) => setLoad({ state: 'error', error: e.message || 'Could not reach the database' }), [])
  useEffect(() => { fetchLibrary().then(apply, fail) }, [apply, fail])
  // Fresh data when coming back to the tab (files the Mac sent, link status),
  // unless uploads or previews are in progress
  const busyRef = useRef(false)
  useEffect(() => {
    const onShow = () => { if (document.visibilityState === 'visible' && !busyRef.current) fetchLibrary().then(apply, () => {}) }
    document.addEventListener('visibilitychange', onShow)
    return () => document.removeEventListener('visibilitychange', onShow)
  }, [apply])
  const retry = () => { setLoad({ state: 'loading', error: '' }); fetchLibrary().then(apply, fail) }

  // Remember the last printer/material/temps on this device
  useEffect(() => {
    try { localStorage.setItem(DRAFT_KEY, JSON.stringify({ printer: draft.printer, material: draft.material, nozzle: draft.nozzle, bed: draft.bed })) } catch { /* private mode */ }
  }, [draft.printer, draft.material, draft.nozzle, draft.bed])

  // Where new files go: into the project being viewed, if any. Otherwise
  // each file is auto-sorted by its name (see autosort.js); files that match
  // no project land in Unsorted, under the category being viewed (or Personal).
  const activeProject = projects.find((p) => p.id === project) || null
  const activeFolder = activeProject && (folder === LOOSE || (activeProject.folders || []).includes(folder)) ? folder : null
  const dropProject = view === 'catalog' ? activeProject : null
  const fallbackCat = CATS.includes(cat) && view === 'catalog' ? cat : 'Personal'
  const dropLabel = dropProject ? `Drop to add to ${dropProject.name}` : 'Drop to sort into projects'

  // Preview pictures are made one at a time in the background: right after
  // an upload (from the file still in memory), and for older files that
  // don't have one yet (downloaded once, then drawn).
  const thumbQueue = useRef([])
  const thumbTried = useRef(new Set())
  const thumbBusy = useRef(false)
  const [thumbProgress, setThumbProgress] = useState(null) // { done, total }
  const [thumbErrors, setThumbErrors] = useState({}) // file id -> why its preview failed
  useEffect(() => { busyRef.current = !!thumbProgress || Object.keys(uploading).length > 0 }, [thumbProgress, uploading])
  const runThumbs = useCallback(async () => {
    if (thumbBusy.current) return
    thumbBusy.current = true
    let done = 0
    let failed = 0
    let lastError = ''
    try {
      while (thumbQueue.current.length) {
        setThumbProgress({ done, total: done + thumbQueue.current.length })
        const job = thumbQueue.current.shift()
        thumbTried.current.add(job.id)
        try {
          let blob = job.blob
          if (!blob) {
            try { blob = await fetchStoredFile(job.id) } catch (e) { throw new Error(`Couldn't download the file to draw it (${e.message})`) }
          }
          const pic = await makeThumb(blob, job.ext)
          let saved
          try { saved = await saveThumb(job.id, pic) } catch (e) { throw new Error(`Drew the preview but couldn't save it (${e.message})`) }
          setFiles((fs) => fs.map((f) => (f.id === job.id ? { ...f, thumbV: saved.thumbV } : f)))
          setThumbErrors((m) => { const n = { ...m }; delete n[job.id]; return n })
        } catch (e) {
          console.warn('Print Hub: preview failed for', job.id, e)
          failed++
          lastError = e.message
          setThumbErrors((m) => ({ ...m, [job.id]: e.message }))
          reportProblem({ problem: 'preview', ext: job.ext, size: job.blob?.size, fromUpload: !!job.blob, error: e.message })
        }
        done++
      }
    } finally {
      thumbBusy.current = false
      setThumbProgress(null)
      // failures show on each card ("No picture") and in its panel, not as a toast on every load
      if (failed) console.warn(`Print Hub: ${failed} preview(s) couldn't be made; last error: ${lastError}`)
    }
  }, [showToast])
  const retryThumb = (f) => {
    setThumbErrors((m) => { const n = { ...m }; delete n[f.id]; return n })
    thumbQueue.current.push({ id: f.id, ext: f.ext })
    runThumbs()
  }
  useEffect(() => {
    if (load.state !== 'ready') return
    const missing = files.filter((f) => f.hasFile && !f.thumbV && canThumb(f.ext) && !thumbTried.current.has(f.id)
      && !thumbQueue.current.some((j) => j.id === f.id))
    if (!missing.length) return
    for (const f of missing) { thumbTried.current.add(f.id); thumbQueue.current.push({ id: f.id, ext: f.ext }) }
    runThumbs()
  }, [load.state, files, runThumbs])

  // found: [{ file, path }] from a drop or the pickers. Folders and .zip
  // files are opened up; every 3D file inside is added.
  const addFound = async (found) => {
    if (load.state !== 'ready') return
    const many = found.length > 1 || found.some((x) => x.path.includes('/') || /\.zip$/i.test(x.file.name))
    if (many) showToast('Opening…')
    const { items, badZips } = await expand(found)
    if (badZips.length) showToast(`Couldn't open ${badZips.join(', ')}`)
    return addItems(items)
  }

  const addItems = async (items) => {
    const supported = items.filter(({ file }) => EXTS.includes(file.name.split('.').pop().toLowerCase()))
    const skipped = items.length - supported.length
    if (!supported.length) return showToast('No 3D files found. Use STL, 3MF, OBJ, STEP or G-code (folders and .zip files are fine).')
    // same name and size as a file already in the library = a duplicate
    const key = (name, ext, size) => `${name.toLowerCase()}.${ext}|${size}`
    const have = new Set(filesRef.current.map((f) => key(f.name, f.ext, f.size)))
    // a duplicate whose 3D file was never stored gets the file filled in instead
    // (if a file was added twice before storage worked, one copy is filled in
    // and its empty twins are removed)
    const missing = new Map()
    for (const f of filesRef.current.filter((x) => !x.hasFile)) {
      const k = key(f.name, f.ext, f.size)
      missing.set(k, [...(missing.get(k) || []), f])
    }
    const refill = []
    const twins = []
    const undated = new Map(filesRef.current.filter((f) => f.hasFile && !f.modified).map((f) => [key(f.name, f.ext, f.size), f]))
    const dated = []
    const dates = new Map()
    const ok = supported.filter(({ file }) => {
      const parts = file.name.split('.'); const ext = parts.pop().toLowerCase()
      const k = key(parts.join('.'), ext === 'stp' ? 'step' : ext === 'gco' ? 'gcode' : ext, file.size)
      if (missing.has(k)) {
        const [old, ...extra] = missing.get(k)
        twins.push(...extra.map((x) => x.id))
        refill.push(old.modified || !file.lastModified ? { entry: old, file } : { entry: { ...old, modified: file.lastModified }, file, save: true })
        missing.delete(k)
        return false
      }
      if (undated.has(k) && file.lastModified) { dated.push(undated.get(k).id); dates.set(undated.get(k).id, file.lastModified); undated.delete(k) }
      if (have.has(k)) return false
      have.add(k)
      return true
    })
    const dupes = supported.length - ok.length - refill.length
    if (twins.length) {
      filesRef.current = filesRef.current.filter((f) => !twins.includes(f.id))
      setFiles(filesRef.current)
      deleteFiles(twins, false).catch(saveFailed)
    }
    if (dated.length) updateMany(dated, (f) => ({ ...f, modified: dates.get(f.id) }), `Added the file date to ${dated.length} file${dated.length === 1 ? '' : 's'}`)
    if (!ok.length && !refill.length && dated.length) return
    if (!ok.length && refill.length) return uploadAll(refill, `Saving ${refill.length} missing file${refill.length === 1 ? '' : 's'}`, true)
    if (!ok.length) return showToast(`Already in your library: ${dupes} file${dupes === 1 ? '' : 's'}`)
    const added = ok.map(({ file: f, folder }) => {
      const parts = f.name.split('.')
      const ext = parts.pop().toLowerCase()
      const auto = autoPlace(parts.join('.'), folder, projects)
      const pr = dropProject || auto.project
      // folder inside the project: the one being viewed, else a Mac subfolder with the same name
      const segs = folder.split('/').map(normalize)
      const sub = pr === dropProject && activeFolder && activeFolder !== LOOSE ? activeFolder
        : (pr?.folders || []).find((fo) => segs.includes(normalize(fo))) || null
      const folderTag = auto.tag
      return {
        entry: {
          id: uid('f'), name: parts.join('.'),
          ext: ext === 'stp' ? 'step' : ext === 'gco' ? 'gcode' : ext,
          size: f.size, category: pr ? pr.category : fallbackCat, projectId: pr?.id || null, subfolder: pr ? sub : null, tags: folderTag ? [folderTag] : [], fav: false, prints: [], added: Date.now(), hasFile: false,
          modified: f.lastModified || null,
          stage: guessStage(parts.join('.')),
          sourcePath: folder ? `${folder}/${f.name}` : f.name,
        },
        file: f,
      }
    })
    setFiles((prev) => [...added.map((a) => a.entry), ...prev])
    setView('catalog')
    if (added.length === 1) setSel(added[0].entry.id)
    const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`
    const sortedIds = new Set(added.map((a) => a.entry.projectId).filter(Boolean))
    const unsorted = added.filter((a) => !a.entry.projectId).length
    const summary = dropProject
      ? `Added ${plural(added.length, 'file')} to ${dropProject.name}`
      : sortedIds.size
        ? `Sorted ${plural(added.length - unsorted, 'file')} into ${plural(sortedIds.size, 'project')}` + (unsorted ? ` · ${unsorted} unsorted` : '')
        : `Added ${plural(added.length, 'file')} to Unsorted`
    const skippedNote = (dupes ? ` · ${dupes} already here` : '') + (skipped ? ` · skipped ${skipped} non-3D` : '')
    showToast(summary + skippedNote)
    return uploadAll([...added.map((a) => ({ ...a, save: true })), ...refill], summary + skippedNote + (refill.length ? ` · filled in ${refill.length} missing` : ''))
  }

  // Sends each file to storage; rows marked save go to the database first.
  // Refills (rows already there, file missing) show their own toast up front.
  const uploadAll = async (list, summary, refillOnly = false) => {
    if (refillOnly) showToast(summary + '…')
    let failed = 0
    let lastError = ''
    for (const { entry, file, save } of list) {
      try {
        if (save) await saveFile(entry)
        setUploading((u) => ({ ...u, [entry.id]: 0 }))
        await uploadFile(storage, entry.id, file, (pct) => setUploading((u) => ({ ...u, [entry.id]: Math.round(pct) })))
        setFiles((fs) => fs.map((f) => (f.id === entry.id ? { ...f, hasFile: true, modified: entry.modified ?? f.modified } : f)))
        thumbQueue.current.push({ id: entry.id, ext: entry.ext, blob: file })
        runThumbs()
      } catch (e) {
        failed++
        lastError = e.message
        console.error('Print Hub upload failed', e)
        reportProblem({ problem: 'upload', ext: entry.ext, size: file.size, error: e.message })
      } finally {
        setUploading((u) => { const n = { ...u }; delete n[entry.id]; return n })
      }
    }
    showToast(failed
      ? `${failed} of ${list.length} file${list.length > 1 ? 's' : ''} didn't upload: ${lastError}`
      : summary, failed ? 10000 : undefined)
  }
  const addFilesRef = useRef(addFound)
  useEffect(() => { addFilesRef.current = addFound })

  // Window-wide drag & drop
  useEffect(() => {
    let depth = 0
    const hasFiles = (e) => e.dataTransfer?.types?.includes('Files')
    const onEnter = (e) => { if (!hasFiles(e)) return; e.preventDefault(); depth++; setDragging(true) }
    const onOver = (e) => { if (hasFiles(e)) e.preventDefault() }
    const onLeave = () => { depth = Math.max(0, depth - 1); if (!depth) setDragging(false) }
    const onDrop = (e) => {
      if (!hasFiles(e)) return
      e.preventDefault(); depth = 0; setDragging(false)
      const grab = grabDropped(e.dataTransfer) // must run before the handler returns
      grab().then((found) => addFilesRef.current(found)).catch(() => showToast("Couldn't read what was dropped. Try Add files."))
    }
    window.addEventListener('dragenter', onEnter)
    window.addEventListener('dragover', onOver)
    window.addEventListener('dragleave', onLeave)
    window.addEventListener('drop', onDrop)
    return () => {
      window.removeEventListener('dragenter', onEnter)
      window.removeEventListener('dragover', onOver)
      window.removeEventListener('dragleave', onLeave)
      window.removeEventListener('drop', onDrop)
    }
  }, [])

  // Escape closes the drawer
  useEffect(() => {
    if (!sel) return
    const onKey = (e) => { if (e.key === 'Escape') setSel(null) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [sel])

  const updateFile = (id, fn) => {
    const cur = filesRef.current.find((f) => f.id === id)
    if (!cur) return
    const next = fn(cur)
    filesRef.current = filesRef.current.map((f) => (f.id === id ? next : f))
    setFiles(filesRef.current)
    saveFile(next).catch(saveFailed)
  }

  // Printer/material/project rows save a moment after you stop typing
  const profileTimers = useRef({})
  const profiles = { printers: [printers, setPrinters], materials: [materials, setMaterials], projects: [projects, setProjects], spools: [spools, setSpools] }
  const editProfile = (kind, id, key, val) => {
    const [rows, setRows] = profiles[kind]
    const next = rows.map((r) => (r.id === id ? { ...r, [key]: val } : r))
    setRows(next)
    const row = next.find((r) => r.id === id)
    clearTimeout(profileTimers.current[id])
    profileTimers.current[id] = setTimeout(() => saveProfile(kind, row).catch(saveFailed), 500)
  }
  const addProfile = (kind, row) => {
    const [rows, setRows] = profiles[kind]
    setRows([...rows, row])
    saveProfile(kind, row).catch(saveFailed)
  }
  const removeProfile = (kind, id) => {
    const [rows, setRows] = profiles[kind]
    clearTimeout(profileTimers.current[id])
    setRows(rows.filter((r) => r.id !== id))
    deleteProfile(kind, id).catch(saveFailed)
    if (kind === 'projects') {
      setFiles((fs) => fs.map((f) => (f.projectId === id ? { ...f, projectId: null } : f)))
      if (project === id) setProject(null)
    }
  }
  const openProject = (id) => { setOpenSet(null); setProject(id); setFolder(null); setEditFolders(false); setCat('All'); setTag(null); setView('catalog') }

  // ----- folders inside a project -----
  const setProjectFolders = (pid, folders) => {
    const pr = projects.find((p) => p.id === pid)
    if (!pr) return
    const next = { ...pr, folders }
    setProjects((ps) => ps.map((p) => (p.id === pid ? next : p)))
    saveProfile('projects', next).catch(saveFailed)
  }
  const addFolder = (pid) => {
    const pr = projects.find((p) => p.id === pid)
    const name = (window.prompt(`New folder in ${pr?.name || 'this project'}:`) || '').replace(/\s+/g, ' ').trim().slice(0, 60)
    if (!name) return null
    const existing = (pr.folders || []).find((f) => f.toLowerCase() === name.toLowerCase())
    if (!existing) setProjectFolders(pid, [...(pr.folders || []), name])
    return existing || name
  }
  const renameFolder = (pid, from) => {
    const to = (window.prompt(`Rename the folder "${from}" to:`, from) || '').replace(/\s+/g, ' ').trim().slice(0, 60)
    if (!to || to === from) return
    setProjects((ps) => ps.map((p) => (p.id === pid ? { ...p, folders: p.folders.map((f) => (f === from ? to : f)) } : p)))
    setFiles((fs) => fs.map((f) => (f.projectId === pid && f.subfolder === from ? { ...f, subfolder: to } : f)))
    if (folder === from) setFolder(to)
    changeFolder(pid, from, to).catch(saveFailed)
  }
  const removeFolder = (pid, name) => {
    if (!window.confirm(`Remove the folder "${name}"? Its files stay in the project, just not in a folder.`)) return
    setProjects((ps) => ps.map((p) => (p.id === pid ? { ...p, folders: p.folders.filter((f) => f !== name) } : p)))
    setFiles((fs) => fs.map((f) => (f.projectId === pid && f.subfolder === name ? { ...f, subfolder: null } : f)))
    if (folder === name) setFolder(null)
    changeFolder(pid, name, null).catch(saveFailed)
  }
  const moveFiles = (ids, sub) => {
    setFiles((fs) => fs.map((f) => (ids.includes(f.id) && f.projectId ? { ...f, subfolder: sub || null } : f)))
    moveToFolder(ids, sub || null).then(() => showToast(`Moved ${ids.length} file${ids.length === 1 ? '' : 's'} to ${sub || 'no folder'}`)).catch(saveFailed)
    setPicked(new Set())
  }
  // Changes many files at once (Select mode), then saves them a few at a time
  const updateMany = async (ids, fn, done) => {
    const next = filesRef.current.filter((f) => ids.includes(f.id)).map(fn)
    const byId = new Map(next.map((f) => [f.id, f]))
    filesRef.current = filesRef.current.map((f) => byId.get(f.id) || f)
    setFiles(filesRef.current)
    setPicked(new Set())
    const queue = [...next]
    let failed = 0
    await Promise.all(Array.from({ length: 4 }, async () => {
      while (queue.length) { try { await saveFile(queue.shift()) } catch { failed++ } }
    }))
    showToast(failed ? `${failed} of ${next.length} didn't save. Try again.` : done)
  }
  const moveToProject = (ids, pid) => {
    const pr = projects.find((p) => p.id === pid) || null
    updateMany(ids, (f) => ({ ...f, projectId: pr?.id || null, category: pr ? pr.category : f.category,
      subfolder: pr && pr.id === f.projectId ? f.subfolder : null }),
    `Moved ${ids.length} file${ids.length === 1 ? '' : 's'} to ${pr ? pr.name || 'Untitled' : 'Unsorted'}`)
  }
  // Turns a flag on for all picked files, or off if they all have it already
  const flagMany = (ids, key, label) => {
    const on = !filesRef.current.filter((f) => ids.includes(f.id)).every((f) => f[key])
    updateMany(ids, (f) => ({ ...f, [key]: on }), `${on ? 'Marked' : 'Unmarked'} ${ids.length} as ${label}`)
  }
  const projectName = (id) => projects.find((p) => p.id === id)?.name

  // ---- sets ----
  const updateSet = (id, fn) => {
    const cur = sets.find((x) => x.id === id)
    if (!cur) return
    const next = fn(cur)
    setSets((ss) => ss.map((x) => (x.id === id ? next : x)))
    saveSet(next).catch(saveFailed)
    // the pieces follow the set's project
    if (next.projectId !== cur.projectId || next.category !== cur.category) {
      const ids = filesRef.current.filter((f) => f.setId === id).map((f) => f.id)
      if (ids.length) updateMany(ids, (f) => ({ ...f, projectId: next.projectId, category: next.category, subfolder: null }), 'Moved the set')
    }
  }
  // name: the start the pieces' names share ("FLINT SORT CADDY - piece 1…" -> "FLINT SORT CADDY")
  const setNameFor = (list) => {
    let pre = list[0]?.name || ''
    for (const f of list) while (pre && !f.name.toLowerCase().startsWith(pre.toLowerCase())) pre = pre.slice(0, -1)
    pre = pre.replace(/[\s\-_.(]+$/, '').trim()
    return pre.length >= 3 ? pre : 'New set'
  }
  const makeSet = async (ids) => {
    const list = filesRef.current.filter((f) => ids.includes(f.id))
    if (list.length < 2) return showToast('Pick at least 2 files to make a set')
    const first = list[0]
    const set = { id: uid('s'), name: setNameFor(list), fav: false, stage: list.every((f) => f.stage === 'final') ? 'final' : 'raw',
      projectId: first.projectId, category: first.category, added: Date.now() }
    try { setSets((ss) => [set, ...ss.filter((x) => x.id !== set.id)]); await saveSet(set) } catch (e) { return saveFailed(e) }
    await updateMany(ids, (f) => ({ ...f, setId: set.id, projectId: set.projectId, category: set.category }), `Made a set of ${list.length}`)
    setSelecting(false)
    setOpenSet(set.id)
    setRenamingSet(true)
  }
  const addToSet = (ids, setId) => {
    const set = sets.find((x) => x.id === setId)
    if (set) updateMany(ids, (f) => ({ ...f, setId, projectId: set.projectId, category: set.category }), `Added ${ids.length} to ${set.name}`)
  }
  const removeFromSet = (ids) => updateMany(ids, (f) => ({ ...f, setId: null }), `Took ${ids.length} out of the set`)
  const ungroup = (id) => {
    const set = sets.find((x) => x.id === id)
    if (!set || !window.confirm(`Ungroup "${set.name}"? Its pieces become single files again. Nothing is deleted.`)) return
    filesRef.current = filesRef.current.map((f) => (f.setId === id ? { ...f, setId: null } : f))
    setFiles(filesRef.current)
    setSets((ss) => ss.filter((x) => x.id !== id))
    setOpenSet(null)
    deleteSet(id).then(() => showToast(`Ungrouped ${set.name}`)).catch(saveFailed)
  }
  const [renamingSet, setRenamingSet] = useState(false)
  const [moreOpen, setMoreOpen] = useState(false) // phone: the More sheet
  // motion (see motion.js): cards when the list changes, the More sheet, toasts
  const gridRef = useCardEntrance([view, cat, project, tag, openSet, sort, showPieces, q, activeFolder].join('|'))
  const sheetRef = useEntrance({ y: 24 }, moreOpen)
  const toastRef = useEntrance({ y: 12 }, toast)
  // Delete one or many: into the Trash (files from the Mac inbox also move
  // into its _trash folder on the Mac)
  const removeFiles = (ids) => {
    const gone = filesRef.current.filter((f) => ids.includes(f.id))
    if (!gone.length) return
    const label = gone.length === 1 ? `"${gone[0].name}"` : `${gone.length} files`
    const now = Date.now()
    setFiles((fs) => fs.filter((f) => !ids.includes(f.id)))
    setTrash((t) => [...gone.map((f) => ({ ...f, trashedAt: now })), ...t])
    setSel(null)
    setPicked(new Set())
    setSelecting(false)
    trashFiles(ids).then(() => showToast(`Moved ${label} to Trash`)).catch(saveFailed)
  }
  const restore = (ids) => {
    const back = trash.filter((f) => ids.includes(f.id))
    setTrash((t) => t.filter((f) => !ids.includes(f.id)))
    setFiles((fs) => [...back.map((f) => ({ ...f, trashedAt: null })), ...fs])
    restoreFiles(ids).then(() => showToast(`Restored ${back.length === 1 ? `"${back[0].name}"` : `${back.length} files`}`)).catch(saveFailed)
  }
  const deleteForever = (ids) => {
    const gone = trash.filter((f) => ids.includes(f.id))
    const label = gone.length === 1 ? `"${gone[0].name}"` : `${gone.length} files`
    if (!window.confirm(`Delete ${label} for good? This can't be undone in Print Hub.`)) return
    setTrash((t) => t.filter((f) => !ids.includes(f.id)))
    deleteFiles(ids).then(() => showToast(`Deleted ${label} for good`)).catch(saveFailed)
  }
  const clearTrash = () => {
    if (!window.confirm(`Empty the Trash? ${trash.length} file${trash.length === 1 ? '' : 's'} will be deleted for good.`)) return
    setTrash([])
    emptyTrash().then(() => showToast('Trash emptied')).catch(saveFailed)
  }
  const requestSync = () => {
    setLink((l) => (l ? { ...l, scanPending: true } : l))
    syncNow().then(() => showToast('Your Mac will sync within a minute')).catch(saveFailed)
    setTimeout(() => { if (!busyRef.current) fetchLibrary().then(apply, () => {}) }, 75000)
  }
  const togglePick = (id) => setPicked((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n })

  const toggleFav = (id) => updateFile(id, (f) => ({ ...f, fav: !f.fav }))

  const ql = q.trim().toLowerCase()
  const curSet = sets.find((x) => x.id === openSet) || null
  const fileSort = sort === 'name' ? (a, b) => shownName(a).localeCompare(shownName(b), undefined, { numeric: true })
    : sort === 'added' ? (a, b) => b.added - a.added
    : sort === 'oldest' ? (a, b) => fileDate(a) - fileDate(b)
    : (a, b) => fileDate(b) - fileDate(a)
  const shown = useMemo(() => (curSet ? files.filter((f) => f.setId === curSet.id) : files.filter((f) =>
    (showPieces || !f.setId || cat === 'Missing') &&
    (cat === 'All' || (cat === 'Favorites' ? f.fav : cat === 'Sellable' ? f.sellable : cat === 'Final' ? f.stage === 'final' : cat === 'Missing' ? !f.hasFile : cat === 'Unsorted' ? !f.projectId : f.category === cat)) &&
    (!project || f.projectId === project) &&
    (!activeFolder || (activeFolder === LOOSE ? !f.subfolder : f.subfolder === activeFolder)) &&
    (!tag || f.tags.includes(tag)) &&
    (!ql || [f.name, f.title, f.notes].some((v) => (v || '').toLowerCase().includes(ql)) || f.tags.some((t) => t.includes(ql)))
  )).sort(fileSort), [files, cat, project, activeFolder, tag, ql, sort, curSet, showPieces]) // eslint-disable-line react-hooks/exhaustive-deps

  // Set cards in the main list (one card per set), filtered like files
  const setCards = useMemo(() => {
    if (curSet || showPieces || activeFolder || cat === 'Missing') return []
    return sets.map((st) => {
      const pieces = files.filter((f) => f.setId === st.id)
      return { ...st, pieces, setCard: true, added: st.added, modified: Math.max(0, ...pieces.map(fileDate)), allTags: [...new Set([...(st.tags || []), ...pieces.flatMap((f) => f.tags)])] }
    }).filter((st) => st.pieces.length &&
      (cat === 'All' || (cat === 'Favorites' ? st.fav : cat === 'Sellable' ? st.pieces.some((f) => f.sellable) : cat === 'Final' ? st.stage === 'final' : cat === 'Unsorted' ? !st.projectId : st.category === cat)) &&
      (!project || st.projectId === project) &&
      (!tag || st.allTags.includes(tag)) &&
      (!ql || [st.name, st.notes].some((v) => (v || '').toLowerCase().includes(ql)) || st.pieces.some((f) => shownName(f).toLowerCase().includes(ql))))
  }, [sets, files, curSet, showPieces, activeFolder, cat, project, tag, ql]) // eslint-disable-line react-hooks/exhaustive-deps
  // Versions of one model ("… v1", "… v2", "… FINAL"): one card, the newest version
  const allVersions = useMemo(() => versionGroups(files, fileDate), [files])
  const versionsOf = (f) => { const v = versionInfo(f.name); return v && !f.setId ? allVersions.get(v.key) || null : null }
  const collapseVersions = !showVersions && !curSet && !selecting && cat !== 'Missing'
  const shownTop = useMemo(() => {
    if (!collapseVersions) return shown
    const best = new Map()
    for (const f of shown) {
      const v = versionInfo(f.name)
      if (!v || f.setId || !allVersions.has(v.key)) continue
      const b = best.get(v.key)
      if (!b || v.rank > versionInfo(b.name).rank || (v.rank === versionInfo(b.name).rank && fileDate(f) > fileDate(b))) best.set(v.key, f)
    }
    return shown.filter((f) => { const v = versionInfo(f.name); return !v || f.setId || !best.has(v.key) || best.get(v.key) === f })
  }, [shown, collapseVersions, allVersions])
  const items = [...setCards, ...shownTop].sort(fileSort)
  // Cards whose names start the same way: lead with the part that differs
  const prefixCount = useMemo(() => {
    const c = new Map()
    for (const f of shown) { if (f.title) continue; const [pre] = splitName(f.name); if (pre) c.set(pre.toLowerCase(), (c.get(pre.toLowerCase()) || 0) + 1) }
    return c
  }, [shown])
  const cardName = (f) => {
    if (f.title) return { main: f.title, sub: null }
    const [pre, rest] = splitName(f.name)
    return pre && prefixCount.get(pre.toLowerCase()) > 1 ? { main: rest, sub: pre } : { main: f.name, sub: null }
  }
  // 3+ loose files sharing a name start probably belong in one set
  const [notSets, setNotSets] = useState(() => { try { return JSON.parse(localStorage.getItem(NOT_SET_KEY) || '[]') } catch { return [] } })
  const setSuggestion = useMemo(() => {
    if (curSet || selecting) return null
    const groups = new Map()
    for (const f of shown) {
      if (f.setId) continue
      const [pre] = splitName(f.name)
      if (!pre) continue
      const k = pre.toLowerCase()
      if (notSets.includes(k)) continue
      if (!groups.has(k)) groups.set(k, { prefix: pre, ids: [] })
      groups.get(k).ids.push(f.id)
    }
    return [...groups.values()].filter((g) => g.ids.length >= 3).sort((a, b) => b.ids.length - a.ids.length)[0] || null
  }, [shown, notSets, curSet, selecting])
  const dismissSuggestion = (prefix) => {
    const next = [...notSets, prefix.toLowerCase()]
    setNotSets(next)
    try { localStorage.setItem(NOT_SET_KEY, JSON.stringify(next)) } catch { /* private mode */ }
  }
  const allTags = useMemo(() => [...new Set([...files.flatMap((f) => f.tags), ...sets.flatMap((x) => x.tags || [])])].sort(), [files, sets])

  const navCount = (label) =>
    label === 'All' ? files.length : label === 'Favorites' ? files.filter((f) => f.fav).length
      : label === 'Sellable' ? files.filter((f) => f.sellable).length
      : label === 'Final' ? files.filter((f) => f.stage === 'final').length
      : label === 'Missing' ? files.filter((f) => !f.hasFile).length
      : label === 'Unsorted' ? files.filter((f) => !f.projectId).length : files.filter((f) => f.category === label).length
  const catTitle = activeProject ? activeProject.name : cat === 'All' ? 'All files' : cat === 'Missing' ? 'Missing files' : cat
  const projectFiles = activeProject ? files.filter((f) => f.projectId === activeProject.id) : []
  // Missing files: which Mac folders they came from, so he knows what to re-add
  const missingFrom = useMemo(() => {
    if (cat !== 'Missing') return []
    const c = new Map()
    for (const f of files) {
      if (f.hasFile) continue
      const parts = (f.sourcePath || '').split('/')
      const k = parts.length > 1 ? parts[0] : ''
      c.set(k, (c.get(k) || 0) + 1)
    }
    return [...c.entries()].sort((a, b) => b[1] - a[1])
  }, [files, cat])
  const heading = curSet ? curSet.name : tag ? `${catTitle} · #${tag}` : catTitle
  const selected = files.find((f) => f.id === sel)

  return (
    <div className="ph">
      <header className="ph-header">
        <div className="ph-brand">
          <div className="ph-title"><span className="ph-title-blue">Print</span> Hub</div>
          <div className="ph-mono ph-count">
            {files.length} file{files.length === 1 ? '' : 's'}
            {thumbProgress && <span className="ph-thumb-progress"> · making previews {thumbProgress.done + 1}/{thumbProgress.total}</span>}
          </div>
        </div>
        <div className="ph-search-wrap">
          <input
            className="ph-search" value={q} placeholder="Search files and tags"
            onChange={(e) => { setQ(e.target.value); setView('catalog') }}
          />
        </div>
        <div style={{ flex: 1 }} />
        <input
          ref={fileRef} type="file" multiple accept=".stl,.3mf,.obj,.step,.stp,.gcode,.gco,.zip" style={{ display: 'none' }}
          onChange={(e) => { if (e.target.files?.length) addFound(fromPicker(e.target.files)); e.target.value = '' }}
        />
        <input
          ref={folderRef} type="file" webkitdirectory="" style={{ display: 'none' }}
          onChange={(e) => { if (e.target.files?.length) addFound(fromPicker(e.target.files)); e.target.value = '' }}
        />
        <button className="ph-btn-outline ph-hide-phone" onClick={() => folderRef.current?.click()}>Add folder</button>
        <button className="ph-btn-primary" onClick={() => fileRef.current?.click()}>Add files</button>
      </header>

      <div className="ph-body-row">
        <aside className="ph-side">
          <nav className="ph-nav ph-nav-tidy" aria-label="Tidy up">
            <div className="ph-label">Tidy up</div>
            <NavItem label="Unsorted" attention count={navCount('Unsorted')} active={view === 'catalog' && !project && cat === 'Unsorted'}
              onClick={() => { setCat('Unsorted'); setProject(null); setOpenSet(null); setView('catalog') }} />
            {navCount('Missing') > 0 && (
              <NavItem label="Missing files" attention count={navCount('Missing')} active={view === 'catalog' && !project && cat === 'Missing'}
                onClick={() => { setCat('Missing'); setProject(null); setOpenSet(null); setView('catalog') }} />
            )}
            <NavItem label="Duplicates" count="" active={view === 'duplicates'} onClick={() => setView('duplicates')} />
            <NavItem label="Mac cleanup" attention count={removed.length} active={view === 'cleanup'} onClick={() => setView('cleanup')} />
            <NavItem label="Trash" count={trash.length || ''} active={view === 'trash'} onClick={() => setView('trash')} />
          </nav>
          <nav className="ph-nav" aria-label="Library">
            <div className="ph-label">Library</div>
            {['All', 'Favorites', 'Final', 'Sellable', ...CATS].map((label) => (
              <NavItem key={label} label={label} gold={label === 'Sellable'} count={navCount(label)} active={view === 'catalog' && !project && cat === label}
                onClick={() => { setCat(label); setProject(null); setOpenSet(null); setView('catalog') }} />
            ))}
          </nav>
          <nav className="ph-nav" aria-label="Projects">
            <div className="ph-label">Projects</div>
            <NavItem label="All projects" count={projects.length} active={view === 'projects'} onClick={() => setView('projects')} />
            {activeProject && view === 'catalog' && (
              <NavItem label={activeProject.name} count={files.filter((f) => f.projectId === project).length} active onClick={() => {}} />
            )}
          </nav>
          <nav className="ph-nav" aria-label="Settings">
            <div className="ph-label">Settings</div>
            <NavItem label="Printers" count={printers.length} active={view === 'printers'} onClick={() => setView('printers')} />
            <NavItem label="Materials" count={materials.length} active={view === 'materials'} onClick={() => setView('materials')} />
            <NavItem label="Filament" count={spools.length} active={view === 'filament'} onClick={() => setView('filament')} />
            <NavItem label="Mac link" count={<span className={'ph-link-dot is-' + linkHealth(link).tone} />} active={view === 'link'} onClick={() => setView('link')} />
          </nav>
          {view === 'catalog' && allTags.length > 0 && (
            <div className="ph-tags-block">
              <div className="ph-label" style={{ paddingBottom: 0 }}>Tags</div>
              <div className="ph-tag-pills">
                {allTags.map((t) => (
                  <button key={t} className="ph-pill" style={segStyle(tag === t)}
                    onClick={() => { setTag(tag === t ? null : t); setView('catalog') }}>{t}</button>
                ))}
              </div>
            </div>
          )}
        </aside>

        <main className="ph-main">
          {/* Phone: one swipeable row of filters instead of the sidebar */}
          {load.state === 'ready' && view === 'catalog' && !curSet && (
            <div className="ph-phone-filters" role="toolbar" aria-label="Filter files">
              {['All', 'Unsorted', ...(navCount('Missing') > 0 ? ['Missing'] : []), 'Favorites', 'Final', 'Sellable', ...CATS].map((label) => (
                <button key={label} className={'ph-fchip' + (!project && !tag && cat === label ? ' is-on' : '') + (label === 'Sellable' ? ' is-gold' : '') + ((label === 'Unsorted' || label === 'Missing') && navCount(label) > 0 ? ' is-waiting' : '')}
                  onClick={() => { setCat(label); setProject(null); setTag(null); setOpenSet(null) }}>
                  {label} <span className="ph-mono">{navCount(label)}</span>
                </button>
              ))}
              {allTags.map((t) => (
                <button key={t} className={'ph-fchip ph-fchip-tag' + (tag === t ? ' is-on' : '')} onClick={() => setTag(tag === t ? null : t)}>#{t}</button>
              ))}
            </div>
          )}
          {load.state === 'loading' && <div className="ph-empty"><div>Loading your library…</div></div>}
          {load.state === 'error' && (
            <div className="ph-empty">
              <div className="ph-empty-title">Couldn't reach the database</div>
              <div>{load.error}</div>
              <button className="ph-btn-outline" onClick={retry}>Try again</button>
            </div>
          )}
          {load.state === 'ready' && storage === 'none' && (
            <div className="ph-banner">File storage isn't turned on, so only file details are saved, not the files themselves. Turn on Vercel Blob for this project to fix it.</div>
          )}
          {load.state === 'ready' && view === 'catalog' && (
            <>
              <div className="ph-head-row" style={{ marginBottom: 20 }}>
                <div className="ph-title-row">
                  <h1 className="ph-h1">{heading}</h1>
                  {activeProject && (
                    <>
                      <StatusPill status={activeProject.status} />
                      <button className="ph-btn-sm" onClick={() => { setProject(null); setFolder(null) }}>Show all files</button>
                    </>
                  )}
                </div>
                <div className="ph-head-actions">
                  {!curSet && cat !== 'Missing' && sets.length > 0 && (
                    <label className="ph-toggle"><input type="checkbox" checked={showPieces} onChange={(e) => setShowPieces(e.target.checked)} /> Show set pieces</label>
                  )}
                  {!curSet && cat !== 'Missing' && allVersions.size > 0 && (
                    <label className="ph-toggle"><input type="checkbox" checked={showVersions} onChange={(e) => setShowVersions(e.target.checked)} /> Show all versions</label>
                  )}
                  <select className="ph-proj-select" value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sort files">
                    {Object.entries(SORTS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                  </select>
                  <div className="ph-hint">Drop 3D files, folders or .zip files anywhere</div>
                  {shown.length > 0 && !selecting && <button className="ph-btn-sm ph-desktop-only" onClick={() => setSelecting(true)}>Select</button>}
                </div>
              </div>
              {curSet && (
                <SetBar set={curSet} projects={projects} count={shown.length} renaming={renamingSet} setRenaming={setRenamingSet}
                  onBack={() => { setOpenSet(null); setSelecting(false); setPicked(new Set()) }}
                  onChange={(fn) => updateSet(curSet.id, fn)} onUngroup={() => ungroup(curSet.id)} />
              )}
              {selecting && (
                <div className="ph-select-bar">
                  <strong>{picked.size} selected</strong>
                  <button className="ph-btn-sm" onClick={() => setPicked(new Set(shown.map((f) => f.id)))}>Select all {shown.length}</button>
                  {picked.size > 0 && <button className="ph-btn-sm" onClick={() => setPicked(new Set())}>Clear</button>}
                  <select className="ph-proj-select" value="" disabled={!picked.size} aria-label="Move to project"
                    onChange={(e) => e.target.value && moveToProject([...picked], e.target.value === '__none' ? null : e.target.value)}>
                    <option value="">Move to project…</option>
                    {CATS.map((c) => (
                      <optgroup key={c} label={c}>
                        {projects.filter((p) => p.category === c).map((p) => <option key={p.id} value={p.id}>{p.name || 'Untitled'}</option>)}
                      </optgroup>
                    ))}
                    <option value="__none">No project (Unsorted)</option>
                  </select>
                  {activeProject && (
                    <select className="ph-proj-select" value="" disabled={!picked.size} aria-label="Move to folder"
                      onChange={(e) => {
                        const v = e.target.value
                        if (v === '__new') { const n = addFolder(activeProject.id); if (n) moveFiles([...picked], n) } else if (v) moveFiles([...picked], v === LOOSE ? null : v)
                      }}>
                      <option value="">Move to folder…</option>
                      {(activeProject.folders || []).map((fo) => <option key={fo} value={fo}>{fo}</option>)}
                      <option value={LOOSE}>No folder</option>
                      <option value="__new">New folder…</option>
                    </select>
                  )}
                  <select className="ph-proj-select" value="" disabled={!picked.size} aria-label="Set status"
                    onChange={(e) => { const v = e.target.value; if (v) updateMany([...picked], (f) => ({ ...f, stage: v }), `Marked ${picked.size} as ${STAGES.find(([k]) => k === v)[1]}`) }}>
                    <option value="">Set status…</option>
                    {STAGES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                  </select>
                  {curSet
                    ? <button className="ph-btn-sm" disabled={!picked.size} onClick={() => removeFromSet([...picked])}>Take out of set</button>
                    : <>
                      <button className="ph-btn-sm" disabled={picked.size < 2} onClick={() => makeSet([...picked])}>Make set</button>
                      {sets.length > 0 && (
                        <select className="ph-proj-select" value="" disabled={!picked.size} aria-label="Add to set"
                          onChange={(e) => { if (e.target.value) { addToSet([...picked], e.target.value); setPicked(new Set()) } }}>
                          <option value="">Add to set…</option>
                          {sets.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                        </select>
                      )}
                    </>}
                  <button className="ph-btn-sm" disabled={!picked.size} onClick={() => flagMany([...picked], 'fav', 'Favorite')}>★ Favorite</button>
                  <button className="ph-btn-sm ph-btn-gold-outline" disabled={!picked.size} onClick={() => flagMany([...picked], 'sellable', 'Sellable')}>$ Sellable</button>
                  <div style={{ flex: 1 }} />
                  <button className="ph-btn-sm ph-danger" disabled={!picked.size} onClick={() => removeFiles([...picked])}>Delete {picked.size || ''}</button>
                  <button className="ph-btn-sm" onClick={() => { setSelecting(false); setPicked(new Set()) }}>Done</button>
                </div>
              )}
              {activeProject?.notes && <div className="ph-project-notes">{activeProject.notes}</div>}
              {activeProject && !selecting && (
                <DesignSteps key={activeProject.id} project={activeProject} files={projectFiles}
                  design={designs[activeProject.id] || {}}
                  onSave={(d) => {
                    const prev = designs[activeProject.id]
                    setDesigns((m) => ({ ...m, [activeProject.id]: d }))
                    return saveDesign({ projectId: activeProject.id, ...d }).catch((e) => { setDesigns((m) => ({ ...m, [activeProject.id]: prev })); saveFailed(e) })
                  }}
                  onOpenFile={(id) => setSel(id)} showToast={showToast} />
              )}
              {activeProject && (
                <div className="ph-folders">
                  <button className={'ph-folder' + (!activeFolder ? ' is-on' : '')} onClick={() => setFolder(null)}>
                    All <span className="ph-mono">{projectFiles.length}</span>
                  </button>
                  {(activeProject.folders || []).map((fo) => (
                    <span key={fo} className={'ph-folder' + (activeFolder === fo ? ' is-on' : '') + (editFolders ? ' is-editing' : '')}>
                      <button className="ph-folder-main" onClick={() => (editFolders ? renameFolder(activeProject.id, fo) : setFolder(fo))}
                        title={editFolders ? 'Rename' : undefined}>
                        <span aria-hidden="true">▸</span> {fo} <span className="ph-mono">{projectFiles.filter((f) => f.subfolder === fo).length}</span>
                        {editFolders && <span className="ph-folder-hint">rename</span>}
                      </button>
                      {editFolders && <button className="ph-folder-x" aria-label={`Remove folder ${fo}`} onClick={() => removeFolder(activeProject.id, fo)}>×</button>}
                    </span>
                  ))}
                  {(activeProject.folders || []).length > 0 && projectFiles.some((f) => !f.subfolder) && (
                    <button className={'ph-folder ph-folder-loose' + (activeFolder === LOOSE ? ' is-on' : '')} onClick={() => setFolder(LOOSE)}>
                      Not in a folder <span className="ph-mono">{projectFiles.filter((f) => !f.subfolder).length}</span>
                    </button>
                  )}
                  <button className="ph-folder ph-folder-add" onClick={() => { const n = addFolder(activeProject.id); if (n) setFolder(n) }}>+ New folder</button>
                  {(activeProject.folders || []).length > 0 && (
                    <button className="ph-folder-edit" onClick={() => setEditFolders((v) => !v)}>{editFolders ? 'Done editing' : 'Edit folders'}</button>
                  )}
                </div>
              )}
              {setSuggestion && (
                <div className="ph-suggest" role="status">
                  <span><strong>{setSuggestion.ids.length} files</strong> start with “{setSuggestion.prefix}”. They look like one print.</span>
                  <button className="ph-btn-sm" onClick={() => makeSet(setSuggestion.ids)}>Make a set of {setSuggestion.ids.length}</button>
                  <button className="ph-btn-link-sm" onClick={() => dismissSuggestion(setSuggestion.prefix)}>Not a set</button>
                </div>
              )}
              {cat === 'Missing' && shown.length > 0 && (
                <div className="ph-project-notes">
                  These files have a name here but no 3D file stored, so they have no picture and can't be downloaded. Most were added before file storage worked.
                  {' '}<strong>To fix them:</strong> press <strong>Add folder</strong> and pick the folder they came from. The hub fills them in; nothing is doubled.
                  {missingFrom.length > 0 && (
                    <span className="ph-missing-from">
                      {' '}They came from: {missingFrom.slice(0, 4).map(([k, n]) => `${k || 'loose files (no folder)'} (${n})`).join(', ')}{missingFrom.length > 4 ? ', and others' : ''}.
                    </span>
                  )}
                </div>
              )}
              {cat === 'Unsorted' && !activeProject && shown.length > 0 && (
                <div className="ph-project-notes">These files didn't match any project's keywords. Open one to pick a project, or add keywords on the Projects page.</div>
              )}
              {items.length > 0 ? (
                <div className="ph-grid" ref={gridRef}>
                  {items.map((f) => {
                    if (f.setCard) return (
                      <SetCard key={f.id} set={f} dim={selecting} date={fmtDate(sort === 'added' ? f.added : f.modified || f.added)}
                        where={projectName(f.projectId) || f.category}
                        onOpen={() => { if (!selecting) { setOpenSet(f.id); setRenamingSet(false) } }}
                        onFav={() => updateSet(f.id, (x) => ({ ...x, fav: !x.fav }))} />
                    )
                    const st = status(f)
                    const inSet = showPieces && f.setId ? sets.find((x) => x.id === f.setId) : null
                    return (
                      <div key={f.id} className={'ph-card' + (selecting && picked.has(f.id) ? ' is-picked' : '')} role="button" tabIndex={0}
                        onClick={() => (selecting ? togglePick(f.id) : setSel(f.id))}
                        onKeyDown={(e) => e.key === 'Enter' && (selecting ? togglePick(f.id) : setSel(f.id))}>
                        {selecting && <span className="ph-check" aria-hidden="true">{picked.has(f.id) ? '✓' : ''}</span>}
                        <div className={'ph-thumb' + (f.thumbV ? ' has-img' : '')}>
                          {f.thumbV
                            ? <><img className="ph-thumb-img" src={thumbUrl(f.id, f.thumbV)} alt="" loading="lazy" /><span className="ph-badge ph-badge-corner">{f.ext.toUpperCase()}</span></>
                            : <>
                              <span className="ph-badge">{f.ext.toUpperCase()}</span>
                              <span className={'ph-thumb-state' + (!f.hasFile ? ' is-missing' : '')}>
                                {!f.hasFile ? 'File missing'
                                  : uploading[f.id] != null ? 'Uploading…'
                                  : thumbErrors[f.id] || !canThumb(f.ext) ? 'No picture'
                                  : 'Picture coming…'}
                              </span>
                            </>}
                          <button className="ph-fav" style={{ color: f.fav ? BLUE : 'var(--muted)' }}
                            aria-label={f.fav ? 'Remove favorite' : 'Add favorite'}
                            onClick={(e) => { e.stopPropagation(); toggleFav(f.id) }}>{f.fav ? '★' : '☆'}</button>
                          {f.sellable && <span className="ph-sell-tag">{f.price ? fmtPrice(f.price) : 'Sellable'}</span>}
                          {f.stage === 'final' && <span className="ph-final-tag">✓ Final</span>}
                          {inSet && <span className="ph-piece-tag" title={`Piece of ${inSet.name}`}>▣ {inSet.name}</span>}
                        </div>
                        <div className="ph-card-body">
                          {(() => { const n = cardName(f); return (
                            <div className="ph-card-name" title={`${f.name}.${f.ext}`}>
                              {n.main}
                              {n.sub && <span className="ph-card-prefix">{n.sub}</span>}
                            </div>
                          ) })()}
                          <div className="ph-card-date ph-mono">
                            {fmtDate(sort === 'added' ? f.added : fileDate(f))}
                            {(() => { const vs = versionsOf(f); return vs && <span className="ph-ver-chip" title={vs.map((x) => versionInfo(x.name).label).join(', ')}>{versionInfo(f.name).label} · {vs.length} versions</span> })()}
                          </div>
                          <div className="ph-card-meta">
                            <span className="ph-ellipsis">{activeProject ? (f.subfolder || 'Not in a folder') : (projectName(f.projectId) || f.category)}</span>
                            {uploading[f.id] != null
                              ? <span className="ph-status ph-mono">{uploading[f.id]}%</span>
                              : <span className="ph-status"><span className="ph-dot6" style={{ background: st.dot }} />{st.label}</span>}
                          </div>
                        </div>
                      </div>
                    )
                  })}
                </div>
              ) : (
                <div className="ph-empty">
                  <div className="ph-empty-title">{curSet ? 'This set is empty' : ql || tag ? 'Nothing matches' : 'No files here yet'}</div>
                  <div>Drag files here or use Add files.</div>
                </div>
              )}
            </>
          )}

          {load.state === 'ready' && view === 'projects' && (
            <ProjectsPage
              projects={projects} files={files}
              onEdit={(id, key, val) => editProfile('projects', id, key, val)}
              onRemove={(id) => {
                const pr = projects.find((p) => p.id === id)
                if (window.confirm(`Delete the project "${pr?.name || 'Untitled'}"? Its files stay in the library.`)) removeProfile('projects', id)
              }}
              onAdd={(category) => addProfile('projects', { id: uid('pr'), name: '', category, status: 'Idea', notes: '', keywords: '', folders: [] })}
              onOpen={openProject}
            />
          )}

          {load.state === 'ready' && view === 'printers' && (
            <ProfileTable
              title="Printers" addLabel="Add printer"
              sub="Printers listed here appear when logging a print. Changes save automatically."
              minWidth={640} cols="1.4fr 0.7fr 1fr 1.6fr 32px"
              headers={['Name', 'Nozzle mm', 'Build volume', 'Notes']}
              kind="printers" rows={printers} onEdit={editProfile} onRemove={removeProfile}
              fields={[
                { key: 'name', placeholder: 'Printer name', strong: true },
                { key: 'nozzle', placeholder: '0.4', mono: true },
                { key: 'volume', placeholder: '250×210×220', mono: true },
                { key: 'notes', placeholder: 'Notes' },
              ]}
              onAdd={() => addProfile('printers', { id: uid('p'), name: '', nozzle: '0.4', volume: '', notes: '' })}
            />
          )}

          {load.state === 'ready' && view === 'duplicates' && (
            <DuplicatesPage files={files} projectName={projectName}
              onDelete={(ids) => {
                setFiles((fs) => fs.filter((f) => !ids.includes(f.id)))
                deleteFiles(ids, false).then(() => showToast(`Deleted ${ids.length} duplicate${ids.length === 1 ? '' : 's'}`)).catch(saveFailed)
              }} />
          )}

          {load.state === 'ready' && view === 'trash' && (
            <TrashPage trash={trash} onRestore={restore} onDelete={deleteForever} onEmpty={clearTrash} />
          )}

          {load.state === 'ready' && view === 'link' && (
            <MacLinkPage link={link} onSync={requestSync} />
          )}

          {load.state === 'ready' && view === 'cleanup' && (
            <CleanupPage
              removed={removed}
              onDone={(ids) => { setRemoved((r) => r.filter((x) => !ids.includes(x.id))); markRemoved(ids).catch(saveFailed) }}
            />
          )}
          {load.state === 'ready' && view === 'cleanup' && (
            <GoneFromMac files={files} macCheck={macCheck} projectName={projectName}
              onDelete={(ids) => {
                filesRef.current = filesRef.current.filter((f) => !ids.includes(f.id))
                setFiles(filesRef.current)
                deleteFiles(ids, false).then(() => showToast(`Deleted ${ids.length} file${ids.length === 1 ? '' : 's'} from the hub`)).catch(saveFailed)
              }} />
          )}

          {load.state === 'ready' && view === 'filament' && (
            <FilamentPage spools={spools} materials={materials} onEdit={editProfile} onRemove={removeProfile}
              onAdd={() => addProfile('spools', { id: uid('sp'), brand: '', material: 'PLA', colorName: '', colorHex: '#cccccc', gramsLeft: 1000, spoolGrams: 1000, cost: '', notes: '' })} />
          )}

          {load.state === 'ready' && view === 'materials' && (
            <ProfileTable
              title="Materials" addLabel="Add material"
              sub="Selecting a material when logging a print fills in its temperatures. Changes save automatically."
              minWidth={680} cols="1fr 0.7fr 0.7fr 0.6fr 1.8fr 32px"
              headers={['Material', 'Nozzle °C', 'Bed °C', 'Fan %', 'Notes']}
              kind="materials" rows={materials} onEdit={editProfile} onRemove={removeProfile}
              fields={[
                { key: 'name', placeholder: 'Material', strong: true },
                { key: 'nozzle', mono: true, number: true },
                { key: 'bed', mono: true, number: true },
                { key: 'fan', mono: true, number: true },
                { key: 'notes', placeholder: 'Notes' },
              ]}
              onAdd={() => addProfile('materials', { id: uid('m'), name: '', nozzle: 210, bed: 60, fan: 100, notes: '' })}
            />
          )}
        </main>
      </div>

      {dragging && (
        <div className="ph-drop">
          <div className="ph-drop-title">{dropLabel}</div>
          <div className="ph-mono" style={{ fontSize: 14, color: 'var(--muted)' }}>STL · 3MF · OBJ · STEP · G-CODE · FOLDERS · ZIP</div>
        </div>
      )}

      {/* Phone: bottom bar within thumb reach */}
      {!selecting && (
        <nav className="ph-bottom-nav" aria-label="Main">
          <button className={view === 'catalog' && !moreOpen ? 'is-on' : ''} onClick={() => { setView('catalog'); setOpenSet(null); setMoreOpen(false) }}>
            <span aria-hidden="true">▦</span>Files
          </button>
          <button className={view === 'projects' && !moreOpen ? 'is-on' : ''} onClick={() => { setView('projects'); setMoreOpen(false) }}>
            <span aria-hidden="true">◫</span>Projects
          </button>
          <button disabled={view !== 'catalog' || !shown.length} onClick={() => { setSelecting(true); setMoreOpen(false) }}>
            <span aria-hidden="true">✓</span>Select
          </button>
          <button className={moreOpen || ['printers', 'materials', 'filament', 'duplicates', 'trash', 'link', 'cleanup'].includes(view) ? 'is-on' : ''} onClick={() => setMoreOpen((v) => !v)}>
            <span aria-hidden="true">⋯</span>More
          </button>
        </nav>
      )}
      {moreOpen && (
        <>
          <div className="ph-backdrop ph-sheet-backdrop" onClick={() => setMoreOpen(false)} />
          <div className="ph-sheet" role="dialog" aria-label="More" ref={sheetRef}>
            {[['Tidy up', [['duplicates', 'Duplicates', ''], ['cleanup', 'Mac cleanup', removed.length], ['trash', 'Trash', trash.length || '']]],
              ['Settings', [['printers', 'Printers', printers.length], ['materials', 'Materials', materials.length], ['filament', 'Filament', spools.length], ['link', 'Mac link', <span key="dot" className={'ph-link-dot is-' + linkHealth(link).tone} />]]]].map(([group, items]) => (
              <div key={group} className="ph-sheet-group" role="group" aria-label={group}>
                <div className="ph-label">{group}</div>
                {items.map(([v, l, n]) => (
                  <button key={v} className={'ph-sheet-item' + (view === v ? ' is-on' : '')} onClick={() => { setView(v); setMoreOpen(false) }}>
                    <span>{l}</span><span className={'ph-mono ph-nav-count' + (v === 'cleanup' && n > 0 ? ' is-waiting' : '')}>{n}</span>
                  </button>
                ))}
              </div>
            ))}
          </div>
        </>
      )}
      {toast && <div className="ph-toast" ref={toastRef}>{toast}</div>}

      {selected && (
        <Drawer
          key={selected.id}
          file={selected}
          uploadPct={uploading[selected.id]}
          thumbError={thumbErrors[selected.id]}
          thumbBusy={!!thumbProgress}
          onRetryThumb={() => retryThumb(selected)}
          printers={printers} materials={materials} projects={projects}
          draft={draft} setDraft={setDraft}
          onClose={() => setSel(null)}
          onFav={() => toggleFav(selected.id)}
          onDelete={() => removeFiles([selected.id])}
          update={(fn) => updateFile(selected.id, fn)}
          versions={versionsOf(selected)}
          onOpenFile={(id) => setSel(id)}
          showToast={showToast}
          onNewFolder={addFolder}
        />
      )}
    </div>
  )
}

// One card for a whole set: first piece's picture, piece count
function SetCard({ set, dim, date, where, onOpen, onFav }) {
  const cover = set.pieces.find((f) => f.thumbV) || set.pieces[0]
  return (
    <div className={'ph-card ph-set-card' + (dim ? ' is-dim' : '')} role="button" tabIndex={0} onClick={onOpen} onKeyDown={(e) => e.key === 'Enter' && onOpen()}>
      <div className={'ph-thumb' + (cover?.thumbV ? ' has-img' : '')}>
        {cover?.thumbV ? <img className="ph-thumb-img" src={thumbUrl(cover.id, cover.thumbV)} alt="" loading="lazy" /> : <span className="ph-badge">SET</span>}
        <span className="ph-set-tag">▣ {set.pieces.length} pieces</span>
        <button className="ph-fav" style={{ color: set.fav ? BLUE : 'var(--muted)' }} aria-label={set.fav ? 'Remove favorite' : 'Add favorite'}
          onClick={(e) => { e.stopPropagation(); onFav() }}>{set.fav ? '★' : '☆'}</button>
        {set.stage === 'final' && <span className="ph-final-tag">✓ Final</span>}
      </div>
      <div className="ph-card-body">
        <div className="ph-card-name">{set.name}</div>
        <div className="ph-card-date ph-mono">{date}</div>
        <div className="ph-card-meta"><span className="ph-ellipsis">{where}</span><span className="ph-status">Set</span></div>
      </div>
    </div>
  )
}

// Top of a set's own page: name, star, status, project, ungroup
function SetBar({ set, projects, count, renaming, setRenaming, onBack, onChange, onUngroup }) {
  const [name, setName] = useState(set.name)
  useEffect(() => { setName(set.name) }, [set.id, set.name])
  const saveName = () => { const n = name.trim(); if (n && n !== set.name) onChange((x) => ({ ...x, name: n })); setRenaming(false) }
  return (
    <div className="ph-setbar">
      <div className="ph-setbar-row">
        <button className="ph-btn-sm" onClick={onBack}>← Back</button>
        {renaming ? (
          <input className="ph-input ph-setbar-name" autoFocus value={name} aria-label="Set name"
            onChange={(e) => setName(e.target.value)} onBlur={saveName} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} />
        ) : (
          <button className="ph-btn-link-sm" onClick={() => setRenaming(true)}>Rename</button>
        )}
        <span className="ph-muted13">{count} piece{count === 1 ? '' : 's'}</span>
        <div style={{ flex: 1 }} />
        <button className="ph-btn-sm" style={{ color: set.fav ? BLUE : 'var(--ink)' }} onClick={() => onChange((x) => ({ ...x, fav: !x.fav }))}>{set.fav ? '★ Fav' : '☆ Fav'}</button>
        <button className="ph-btn-sm ph-danger" onClick={onUngroup}>Ungroup</button>
      </div>
      <div className="ph-setbar-row">
        <div className="ph-seg-row">
          {STAGES.map(([k, l]) => (
            <button key={k} className="ph-seg" style={segStyle(set.stage === k)} onClick={() => onChange((x) => ({ ...x, stage: k }))}>{l}</button>
          ))}
        </div>
        <TagBox tags={set.tags || []} onChange={(tags) => onChange((x) => ({ ...x, tags }))} />
        <select className="ph-proj-select" value={set.projectId || ''} aria-label="Set project"
          onChange={(e) => { const pr = projects.find((p) => p.id === e.target.value); onChange((x) => ({ ...x, projectId: pr?.id || null, category: pr ? pr.category : x.category })) }}>
          <option value="">No project</option>
          {CATS.map((c) => (
            <optgroup key={c} label={c}>
              {projects.filter((p) => p.category === c).map((p) => <option key={p.id} value={p.id}>{p.name || 'Untitled'}</option>)}
            </optgroup>
          ))}
        </select>
      </div>
      <BlurField multiline className="ph-input ph-notes" value={set.notes || ''} placeholder="Notes about this set"
        onSave={(v) => onChange((x) => ({ ...x, notes: v }))} />
    </div>
  )
}

// A text box that saves when you leave it (or press Enter on one line)
function BlurField({ value, onSave, multiline, ...rest }) {
  const [v, setV] = useState(value)
  useEffect(() => { setV(value) }, [value])
  const done = () => { if (v !== value) onSave(v) }
  return multiline
    ? <textarea {...rest} value={v} onChange={(e) => setV(e.target.value)} onBlur={done} />
    : <input {...rest} value={v} onChange={(e) => setV(e.target.value)} onBlur={done} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} />
}

// Tag chips with an add box
function TagBox({ tags, onChange }) {
  const [input, setInput] = useState('')
  return (
    <div className="ph-seg-row" style={{ alignItems: 'center' }}>
      {tags.map((t) => (
        <span key={t} className="ph-chip">
          {t}
          <button aria-label={`Remove ${t}`} onClick={() => onChange(tags.filter((y) => y !== t))}>×</button>
        </span>
      ))}
      <input
        className="ph-tag-input" value={input} placeholder="Add tag + Enter" aria-label="Add tag"
        onChange={(e) => setInput(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Enter') return
          const t = input.trim().toLowerCase().replace(/^#+/, '')
          if (t && !tags.includes(t)) onChange([...tags, t])
          setInput('')
        }}
      />
    </div>
  )
}

// attention: the count is work waiting (Unsorted, Mac cleanup), so it's marked when above 0
function NavItem({ label, count, active, onClick, gold, attention }) {
  const waiting = attention && Number(count) > 0
  return (
    <button className={'ph-nav-item' + (active ? ' is-active' : '') + (gold ? ' is-gold' : '')} onClick={onClick}>
      <span>{gold ? '$ ' : ''}{label}</span>
      <span className={'ph-mono ph-nav-count' + (waiting ? ' is-waiting' : '')}>{count}</span>
    </button>
  )
}

function ProfileTable({ title, addLabel, sub, minWidth, cols, headers, kind, rows, onEdit, onRemove, fields, onAdd }) {
  return (
    <>
      <div className="ph-head-row" style={{ marginBottom: 6 }}>
        <h1 className="ph-h1">{title}</h1>
        <button className="ph-btn-outline" onClick={onAdd}>{addLabel}</button>
      </div>
      <div className="ph-sub">{sub}</div>
      <div className="ph-table">
        <div style={{ minWidth }}>
          <div className="ph-tr ph-th ph-mono" style={{ gridTemplateColumns: cols }}>
            {headers.map((h) => <span key={h}>{h}</span>)}<span />
          </div>
          {rows.map((r) => (
            <div key={r.id} className="ph-tr" style={{ gridTemplateColumns: cols }}>
              {fields.map((f) => (
                <input
                  key={f.key}
                  type={f.number ? 'number' : 'text'}
                  className={'ph-cell' + (f.strong ? ' is-strong' : '') + (f.mono ? ' ph-mono' : '')}
                  value={r[f.key] ?? ''}
                  placeholder={f.placeholder}
                  onChange={(e) => onEdit(kind, r.id, f.key, f.number ? (e.target.value === '' ? '' : Number(e.target.value)) : e.target.value)}
                />
              ))}
              <button className="ph-x" aria-label="Remove"
                onClick={() => onRemove(kind, r.id)}>×</button>
            </div>
          ))}
        </div>
      </div>
    </>
  )
}

function Drawer({ onNewFolder, versions, onOpenFile, file, uploadPct, thumbError, thumbBusy, onRetryThumb, printers, materials, projects, draft, setDraft, onClose, onFav, onDelete, update, showToast }) {
  const backdropRef = useEntrance({}, 'open')
  const panelRef = useEntrance({ x: 28 }, file.id)
  const [price, setPrice] = useState(file.price ?? '')
  useEffect(() => { setPrice(file.price ?? '') }, [file.id, file.price])
  const savePrice = () => {
    const n = Math.round(Number(String(price).replace(/[^0-9.]/g, '')) * 100) / 100
    const next = n > 0 ? n : null
    if (next !== (file.price ?? null)) update((f) => ({ ...f, price: next }))
    setPrice(next ?? '')
  }
  const set = (k) => (e) => setDraft((d) => ({ ...d, [k]: e.target.value }))
  const printerOpts = [...new Set([...printers.map((p) => p.name).filter(Boolean), draft.printer].filter(Boolean))]
  const materialOpts = [...new Set([...materials.map((m) => m.name).filter(Boolean), draft.material].filter(Boolean))]

  const savePrint = () => {
    const p = {
      date: Date.now(), printer: draft.printer, material: draft.material,
      nozzle: +draft.nozzle || 0, bed: +draft.bed || 0, supports: draft.supports, result: draft.result,
    }
    update((f) => ({ ...f, prints: [p, ...f.prints] }))
    setDraft((d) => ({ ...d, result: 'Success' }))
    showToast('Print saved')
  }

  return (
    <>
      <div className="ph-backdrop" onClick={onClose} ref={backdropRef} />
      <div className="ph-drawer" role="dialog" aria-label={file.name} ref={panelRef}>
        <div className="ph-drawer-bar">
          <button className="ph-btn-sm" onClick={onClose}>Close</button>
          <div style={{ flex: 1 }} />
          {uploadPct != null && <span className="ph-mono ph-meta">Uploading {uploadPct}%</span>}
          {file.hasFile && uploadPct == null && <a className="ph-btn-sm ph-btn-link" href={downloadUrl(file.id)} download>Download</a>}
          <button className="ph-btn-sm" style={{ color: file.fav ? BLUE : 'var(--ink)' }} onClick={onFav}>
            {file.fav ? '★ Fav' : '☆ Fav'}
          </button>
          <button className={'ph-btn-sm' + (file.stage === 'final' ? ' ph-btn-final' : '')}
            onClick={() => { const fin = file.stage !== 'final'; update((f) => ({ ...f, stage: fin ? 'final' : guessStage(f.name) === 'final' ? 'cleaned' : guessStage(f.name) })); showToast(fin ? 'Marked Final' : 'No longer Final') }}>
            {file.stage === 'final' ? '✓ Final' : 'Mark Final'}
          </button>
          <button className={'ph-btn-sm' + (file.sellable ? ' ph-btn-gold' : '')}
            onClick={() => { update((f) => ({ ...f, sellable: !f.sellable })); showToast(file.sellable ? 'Taken off Sellable' : 'Added to Sellable') }}>
            {file.sellable ? '$ Sellable' : '+ Sellable'}
          </button>
          <button className="ph-btn-sm ph-danger" onClick={onDelete}>Delete</button>
        </div>

        <div className="ph-drawer-body">
          <div className={'ph-preview' + (file.thumbV ? ' has-img' : '')}>
            {file.thumbV
              ? <img className="ph-thumb-img" src={thumbUrl(file.id, file.thumbV)} alt={`Preview of ${file.name}`} />
              : file.ext === 'step' ? <span className="ph-badge ph-badge-lg">No preview for STEP files</span>
              : !file.hasFile ? <span className="ph-badge ph-badge-lg">No preview: the file itself wasn't stored</span>
              : thumbError ? (
                <div className="ph-preview-error">
                  <div>Preview failed: {thumbError}</div>
                  <button className="ph-btn-sm" onClick={onRetryThumb}>Try again</button>
                </div>
              )
              : thumbBusy ? <span className="ph-badge ph-badge-lg">Making preview…</span>
              : <button className="ph-btn-sm" onClick={onRetryThumb}>Make preview</button>}
          </div>

          {file.sellable && (
            <label className="ph-lbl ph-sell-box">Asking price
              <input className="ph-input" inputMode="decimal" placeholder="$0.00" value={price}
                onChange={(e) => setPrice(e.target.value)} onBlur={savePrice}
                onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} />
              <span className="ph-hint">Only clean, tested prints belong here.</span>
            </label>
          )}

          <div className="ph-col4">
            <div className="ph-drawer-title">{shownName(file)}</div>
            {file.title && <div className="ph-mono ph-meta">File: {file.name}.{file.ext}</div>}
            <div className="ph-mono ph-meta">
              {file.ext.toUpperCase()} · {fmtSize(file.size)}{file.modified ? ` · file date ${fmtDate(file.modified)}` : ''} · added {fmtDate(file.added)}
            </div>
          </div>

          {versions && (
            <div className="ph-col8">
              <div className="ph-field-label">Versions</div>
              <div className="ph-ver-list">
                {versions.map((v) => {
                  const here = v.id === file.id
                  return (
                    <button key={v.id} className={'ph-ver-row' + (here ? ' is-here' : '')} disabled={here} onClick={() => onOpenFile(v.id)}>
                      <span className="ph-ver-label ph-mono">{versionInfo(v.name).label}</span>
                      <span className="ph-ellipsis ph-ver-name">{v.name}.{v.ext}</span>
                      <span className="ph-mono ph-meta">{fmtDate(fileDate(v))}</span>
                      {v.stage === 'final' && <span className="ph-ver-final">✓ Final</span>}
                      {here && <span className="ph-meta">Open</span>}
                    </button>
                  )
                })}
              </div>
              <span className="ph-hint">Grouped by name: same name with v1, v2 or FINAL. The printer nickname (K1, K4, 5M) is ignored.</span>
            </div>
          )}

          <label className="ph-lbl">Title
            <BlurField className="ph-input" value={file.title || ''} placeholder={file.name}
              onSave={(v) => update((f) => ({ ...f, title: v.trim() }))} />
            <span className="ph-hint">Shown in the hub instead of the file name. Downloads keep the file name.</span>
          </label>

          <div className="ph-col8">
            <div className="ph-field-label">Status</div>
            <div className="ph-seg-row">
              {STAGES.map(([k, l]) => (
                <button key={k} className="ph-seg" style={segStyle((file.stage || 'raw') === k)}
                  onClick={() => update((f) => ({ ...f, stage: k }))}>{l}</button>
              ))}
            </div>
          </div>

          <div className="ph-col8">
            <div className="ph-field-label">Category</div>
            <div className="ph-seg-row">
              {CATS.map((c) => (
                <button key={c} className="ph-seg" style={segStyle(file.category === c)}
                  onClick={() => update((f) => ({
                    ...f, category: c,
                    projectId: projects.find((p) => p.id === f.projectId)?.category === c ? f.projectId : null,
                  }))}>{c}</button>
              ))}
            </div>
          </div>

          <label className="ph-lbl">Project
            <select className="ph-input" value={file.projectId || ''}
              onChange={(e) => {
                const pr = projects.find((p) => p.id === e.target.value)
                update((f) => ({ ...f, projectId: pr?.id || null, category: pr ? pr.category : f.category,
                  subfolder: pr && (pr.folders || []).includes(f.subfolder) ? f.subfolder : null }))
              }}>
              <option value="">No project</option>
              {CATS.map((c) => (
                <optgroup key={c} label={c}>
                  {projects.filter((p) => p.category === c).map((p) => <option key={p.id} value={p.id}>{p.name || 'Untitled'}</option>)}
                </optgroup>
              ))}
            </select>
          </label>

          {file.projectId && (
            <label className="ph-lbl">Folder
              <select className="ph-input" value={file.subfolder || ''}
                onChange={(e) => {
                  const v = e.target.value
                  if (v === '__new') { const n = onNewFolder(file.projectId); if (n) update((f) => ({ ...f, subfolder: n })) }
                  else update((f) => ({ ...f, subfolder: v || null }))
                }}>
                <option value="">Not in a folder</option>
                {(projects.find((p) => p.id === file.projectId)?.folders || []).map((fo) => <option key={fo} value={fo}>{fo}</option>)}
                <option value="__new">New folder…</option>
              </select>
            </label>
          )}

          <div className="ph-col8">
            <div className="ph-field-label">Tags</div>
            <TagBox tags={file.tags} onChange={(tags) => update((f) => ({ ...f, tags }))} />
          </div>

          <label className="ph-lbl">Notes
            <BlurField multiline className="ph-input ph-notes" value={file.notes || ''} placeholder="Anything to remember about this file"
              onSave={(v) => update((f) => ({ ...f, notes: v }))} />
          </label>

          <div className="ph-log">
            <div className="ph-section-title">Log a print</div>
            <div className="ph-log-grid">
              <label className="ph-lbl">Printer
                <select className="ph-input" value={draft.printer} onChange={set('printer')}>
                  {printerOpts.length === 0 && <option value="">Add a printer in Settings</option>}
                  {printerOpts.map((o) => <option key={o} value={o}>{o}</option>)}
                </select>
              </label>
              <label className="ph-lbl">Material
                <select className="ph-input" value={draft.material} onChange={(e) => {
                  const m = materials.find((x) => x.name === e.target.value)
                  setDraft((d) => ({ ...d, material: e.target.value, ...(m ? { nozzle: m.nozzle, bed: m.bed } : {}) }))
                }}>
                  {materialOpts.map((o) => <option key={o} value={o}>{o}</option>)}
                </select>
              </label>
              <label className="ph-lbl">Nozzle °C
                <input type="number" className="ph-input ph-mono" value={draft.nozzle} onChange={set('nozzle')} />
              </label>
              <label className="ph-lbl">Bed °C
                <input type="number" className="ph-input ph-mono" value={draft.bed} onChange={set('bed')} />
              </label>
            </div>
            <div className="ph-col6">
              <div className="ph-field-label">Supports</div>
              <div className="ph-seg-row">
                {SUPPORTS.map((o) => (
                  <button key={o} className="ph-seg" style={segStyle(draft.supports === o)}
                    onClick={() => setDraft((d) => ({ ...d, supports: o }))}>{o}</button>
                ))}
              </div>
            </div>
            <div className="ph-col6">
              <div className="ph-field-label">Result</div>
              <div className="ph-seg-row">
                {['Success', 'Failed'].map((o) => (
                  <button key={o} className="ph-seg" style={{ padding: '0 14px', ...segStyle(draft.result === o, o === 'Success' ? 'ok' : 'fail') }}
                    onClick={() => setDraft((d) => ({ ...d, result: o }))}>{o}</button>
                ))}
              </div>
            </div>
            <button className="ph-btn-primary" onClick={savePrint}>Save print</button>
          </div>

          <div className="ph-col10">
            <div className="ph-section-title">Print history</div>
            {file.prints.length === 0 && <div className="ph-muted13">No prints logged yet.</div>}
            {file.prints.map((p, i) => (
              <div key={p.date + '-' + i} className="ph-hist">
                <span className="ph-dot8" style={{ background: p.result === 'Success' ? OK : FAIL }} />
                <div className="ph-hist-main">
                  <div className="ph-hist-top">
                    <span style={{ fontWeight: 500 }}>{p.result}</span>
                    <span className="ph-mono ph-meta">{fmtDate(p.date)}</span>
                  </div>
                  <div className="ph-hist-sum">
                    {[p.printer || 'Unknown printer', p.material, `${p.nozzle}° / ${p.bed}°C`,
                      p.supports === 'None' ? 'No supports' : 'Supports: ' + p.supports.toLowerCase()].join(' · ')}
                  </div>
                </div>
                <button className="ph-x ph-x-sm" aria-label="Remove print"
                  onClick={() => update((f) => ({ ...f, prints: f.prints.filter((_, j) => j !== i) }))}>×</button>
              </div>
            ))}
          </div>
        </div>
      </div>
    </>
  )
}

function StatusPill({ status }) {
  return (
    <span className="ph-status-pill">
      <span className="ph-dot6" style={{ background: STATUS_COLOR[status] || GREY }} />{status}
    </span>
  )
}

function ProjectsPage({ projects, files, onEdit, onRemove, onAdd, onOpen }) {
  const busyWork = projects.filter((p) => p.category === 'Work' && p.status === 'In progress')
  return (
    <>
      <div className="ph-head-row" style={{ marginBottom: 6 }}>
        <h1 className="ph-h1">Projects</h1>
      </div>
      <div className="ph-sub">Each file can belong to a project. Uploaded files are sorted into the project whose auto-sort words appear in the file name. Changes save automatically.</div>
      {busyWork.length > 1 && (
        <div className="ph-banner ph-banner-warn">
          <strong>{busyWork.length} work projects are in progress:</strong> {busyWork.map((p) => p.name).join(', ')}.
          {' '}Your rule: finish one before starting the next.
        </div>
      )}
      {CATS.map((c) => {
        const list = projects.filter((p) => p.category === c)
        return (
          <section key={c} className="ph-proj-section">
            <div className="ph-proj-head">
              <h2 className="ph-h2">{c}</h2>
              <span className="ph-mono ph-count">{list.length}</span>
              <div style={{ flex: 1 }} />
              <button className="ph-btn-outline" onClick={() => onAdd(c)}>Add {c.toLowerCase()} project</button>
            </div>
            <div className="ph-proj-grid">
              {list.map((p) => {
                const count = files.filter((f) => f.projectId === p.id).length
                return (
                  <div key={p.id} className="ph-proj">
                    <div className="ph-proj-top">
                      <input className="ph-cell is-strong ph-proj-name" value={p.name} placeholder="Project name"
                        onChange={(e) => onEdit(p.id, 'name', e.target.value)} />
                      <button className="ph-x" aria-label="Delete project" onClick={() => onRemove(p.id)}>×</button>
                    </div>
                    <div className="ph-proj-row">
                      <span className="ph-dot8" style={{ marginTop: 0, background: STATUS_COLOR[p.status] || GREY }} />
                      <select className="ph-proj-select" value={p.status} onChange={(e) => onEdit(p.id, 'status', e.target.value)}>
                        {STATUSES.map((st) => <option key={st}>{st}</option>)}
                      </select>
                      <select className="ph-proj-select" value={p.category} onChange={(e) => onEdit(p.id, 'category', e.target.value)}>
                        {CATS.map((cc) => <option key={cc}>{cc}</option>)}
                      </select>
                    </div>
                    <label className="ph-kw">
                      <span>Auto-sort words</span>
                      <input className="ph-kw-input" value={p.keywords || ''} placeholder="e.g. hook, cage"
                        onChange={(e) => onEdit(p.id, 'keywords', e.target.value)} />
                    </label>
                    <textarea className="ph-proj-notes" value={p.notes} placeholder="Notes, measurements, what's next…" rows={4}
                      onChange={(e) => onEdit(p.id, 'notes', e.target.value)} />
                    <button className="ph-proj-files" onClick={() => onOpen(p.id)}>
                      {count ? `${count} file${count === 1 ? '' : 's'}` : 'No files yet'}
                      {(p.folders || []).length > 0 && ` · ${p.folders.length} folder${p.folders.length === 1 ? '' : 's'}`} →
                    </button>
                  </div>
                )
              })}
              {list.length === 0 && <div className="ph-muted13">No {c.toLowerCase()} projects yet.</div>}
            </div>
          </section>
        )
      })}
    </>
  )
}

function CleanupPage({ removed, onDone }) {
  const [copied, setCopied] = useState(false)
  // one command for both directions; bash <(…) rather than curl | bash, so it can still ask y/n
  const runCmd = `bash <(curl -fsSL ${window.location.origin}/api/sync-script)`
  return (
    <>
      <div className="ph-head-row" style={{ marginBottom: 6 }}>
        <h1 className="ph-h1">Mac cleanup</h1>
      </div>
      <div className="ph-sub">Keep the hub and your Mac matching. One command does both directions.</div>
      <ol className="ph-steps ph-sync-steps">
        <li>
          Open <strong>Terminal</strong> on your Mac, paste this, and press Return:
          <div className="ph-cmd-row">
            <code className="ph-code ph-cmd">{runCmd}</code>
            <button className="ph-btn-primary" onClick={() => navigator.clipboard?.writeText(runCmd).then(() => setCopied(true)).catch(() => {})}>
              {copied ? 'Copied' : 'Copy command'}
            </button>
          </div>
          <span className="ph-muted13">
            It moves the files you deleted here to your Mac's Trash (it lists them and asks first), then sends the names and sizes of your Mac's 3D files back here.
          </span>
        </li>
        <li>When it says Done: <button className="ph-btn-outline" onClick={() => window.location.reload()}>Show results</button></li>
      </ol>

      <section className="ph-gone" aria-labelledby="del-h">
        <h2 className="ph-h2" id="del-h">Deleted here, still on your Mac</h2>
        {removed.length === 0 ? (
          <div className="ph-muted13">Nothing waiting. Files you delete in the hub show up here until the command removes them from your Mac.</div>
        ) : (
          <div className="ph-table">
            <div style={{ minWidth: 600 }}>
              <div className="ph-tr ph-th ph-mono" style={{ gridTemplateColumns: '1.4fr 0.5fr 1.6fr 0.7fr 130px' }}>
                <span>File</span><span>Size</span><span>Came from</span><span>Deleted</span><span />
              </div>
              {removed.map((r) => (
                <div key={r.id} className="ph-tr ph-cleanup-row" style={{ gridTemplateColumns: '1.4fr 0.5fr 1.6fr 0.7fr 130px' }}>
                  <span className="ph-ellipsis" style={{ fontWeight: 500 }}>{r.name}.{r.ext}</span>
                  <span className="ph-mono ph-meta">{fmtSize(r.size)}</span>
                  <span className="ph-mono ph-meta ph-ellipsis" title={r.sourcePath || ''}>{r.sourcePath || '—'}</span>
                  <span className="ph-mono ph-meta">{fmtDate(r.removedAt)}</span>
                  <button className="ph-btn-sm" title="Leave this file on the Mac and take it off the list" onClick={() => onDone([r.id])}>Keep on Mac</button>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>
    </>
  )
}
