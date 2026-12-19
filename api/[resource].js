/* global Buffer */
import {
  httpError, readRaw, blobToken, blobOn, databaseUrl,
  loadAll, listRemoved, saveMacInventory, saveSet, deleteSet, saveFile, attachFile, deleteFile, deleteFiles, markRemoved, fileForDownload, changeFolder, moveToFolder,
  savePrinter, saveMaterial, saveProject, saveSpool, deleteProfile,
  saveLocal, openStored, MAX_FILE_BYTES, BLOB_PREFIX, saveThumb, readThumb, saveDesign, trashFiles, restoreFiles, emptyTrash,
} from './_lib/printhub.js'
import { linkTasks, linkDone, linkScan, linkTicket, linkUploaded, requestScan, macAppZip, hubOrigin } from './_lib/link.js'
import { cleanupScript, inventoryScript, syncScript } from '../src/cleanup.js'

// /api/state                    GET     files + printers + materials + storage mode
// /api/files                    PUT     save one file's details;  DELETE ?id=
// /api/attach                   POST    {id, pathname} after a file upload finishes
// /api/upload                   POST    Vercel Blob client-upload handshake
// /api/local-file?id=&name=     PUT     raw file body (developer's computer only)
// /api/file?id=                 GET     download the stored file
// /api/delete-files            POST    {ids, macCleanup?} delete for good (tells the Mac, unless macCleanup is false)
// /api/trash-files | restore-files  POST  {ids} move into / out of the Trash
// /api/empty-trash              POST    delete everything in the Trash for good
// /api/link-app                 GET     the Mac link setup app (zip)
// /api/link-sync                POST    Sync now: the Mac looks at the inbox on its next check-in
// /api/link-tasks?status=&inbox=  GET   Mac check-in: jobs to do (text)
// /api/link-done | link-scan    POST    Mac results / inbox listing (text, tab-separated)
// /api/link-ticket?id=          POST    where and how the Mac uploads one file
// /api/link-uploaded?id=        POST    the Mac finished uploading one file
// /api/folder                   POST    {projectId, from, to|null} rename or remove a project folder
// /api/move-files               POST    {ids, subfolder} put files into a folder
// /api/removed                  POST    {ids} mark cleanup-list entries as handled
// /api/thumb?id=&v=             GET     preview picture;  PUT {id, type, data(base64)}
// /api/sets                     PUT     save one set;  DELETE ?id= ungroup it
// /api/sync-script              GET     one script: trash hub-deleted files on the Mac (asks), then send the Mac's file list
// /api/mac-inventory-script     GET     script that sends the Mac's 3D file list (name, size)
// /api/mac-inventory            POST    raw "name<TAB>size" lines from that script
// /api/cleanup-script           GET     the Mac cleanup script for the current list (run with bash <(curl …))
// /api/printers | materials | projects | spools  PUT     save one row;  DELETE ?id=
export default async function handler(req, res) {
  const resource = req.query.resource
  const method = req.method

  // Preview pictures. The address includes the picture's version (?v=), so
  // browsers can keep them for good and still see a new one when it changes.
  if (resource === 'thumb' && method === 'GET') {
    try {
      const { data, type } = await readThumb(req.query.id)
      res.setHeader('content-type', type)
      res.setHeader('cache-control', 'public, max-age=31536000, immutable')
      return res.end(data)
    } catch (e) {
      return res.status(e.status || 500).json({ error: e.status ? e.message : 'Server error' })
    }
  }

  // Download a stored file (a plain link, so the browser saves it directly)
  if (resource === 'file' && method === 'GET') {
    try {
      const row = await fileForDownload(req.query.id)
      const { stream, size } = await openStored(row.blob_path)
      const filename = `${row.name}.${row.ext}`.replace(/["\\\r\n]/g, '_')
      res.setHeader('content-type', 'application/octet-stream')
      res.setHeader('content-disposition', `attachment; filename="${filename.replace(/[^\x20-\x7e]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(filename)}`)
      res.setHeader('cache-control', 'private, no-store')
      if (size) res.setHeader('content-length', String(size))
      stream.on('error', () => res.destroy())
      return stream.pipe(res)
    } catch (e) {
      return res.status(e.status || 500).json({ error: e.status ? e.message : 'Server error' })
    }
  }

  if (resource === 'link-app' && method === 'GET') {
    const zip = await macAppZip(hubOrigin(req))
    res.setHeader('content-type', 'application/zip')
    res.setHeader('content-disposition', 'attachment; filename="Print Hub Link Setup.zip"')
    res.setHeader('cache-control', 'no-store')
    return res.end(Buffer.from(zip))
  }

  if (!databaseUrl()) return res.status(503).json({ error: 'DATABASE_URL not set' })

  // The Mac link talks plain text
  if (resource.startsWith('link-') && resource !== 'link-sync') {
    res.setHeader('content-type', 'text/plain; charset=utf-8')
    res.setHeader('cache-control', 'no-store')
    try {
      const text = () => (typeof req.body === 'string' ? req.body : readRaw(req, 5 * 1024 * 1024).then((b) => b.toString('utf8')))
      if (resource === 'link-tasks' && method === 'GET') return res.end(await linkTasks({ status: req.query.status, inbox: req.query.inbox }))
      if (resource === 'link-done' && method === 'POST') return res.end(await linkDone(await text()))
      if (resource === 'link-scan' && method === 'POST') return res.end(await linkScan(await text()))
      if (resource === 'link-ticket' && method === 'POST') return res.end(await linkTicket(req.query.id, hubOrigin(req)))
      if (resource === 'link-uploaded' && method === 'POST') return res.end(await linkUploaded(req.query.id))
      return res.status(404).end('Not found\n')
    } catch (e) {
      if (!e.status) console.error(e)
      return res.status(e.status || 500).end((e.status ? e.message : 'Server error') + '\n')
    }
  }

  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) && !Buffer.isBuffer(req.body) ? req.body : {}

  try {
    if (resource === 'state' && method === 'GET') return res.json(await loadAll())

    // Same script as the download button, so the Mac can run it straight from here
    if (resource === 'mac-inventory-script' && method === 'GET') {
      const host = String(req.headers['x-forwarded-host'] || req.headers.host || '')
      if (!/^[A-Za-z0-9.-]+(:\d+)?$/.test(host)) return res.status(400).json({ error: 'Bad host' })
      res.setHeader('content-type', 'text/plain; charset=utf-8')
      res.setHeader('cache-control', 'no-store')
      return res.end(inventoryScript(`${/^(localhost|127\.)/.test(host) ? 'http' : 'https'}://${host}`))
    }
    if (resource === 'sync-script' && method === 'GET') {
      const host = String(req.headers['x-forwarded-host'] || req.headers.host || '')
      if (!/^[A-Za-z0-9.-]+(:\d+)?$/.test(host)) return res.status(400).json({ error: 'Bad host' })
      res.setHeader('content-type', 'text/plain; charset=utf-8')
      res.setHeader('cache-control', 'no-store')
      return res.end(syncScript(await listRemoved(), `${/^(localhost|127\.)/.test(host) ? 'http' : 'https'}://${host}`))
    }
    if (resource === 'mac-inventory' && method === 'POST') {
      return res.json(await saveMacInventory(await readRaw(req, 4 * 1024 * 1024)))
    }

    if (resource === 'cleanup-script' && method === 'GET') {
      res.setHeader('content-type', 'text/plain; charset=utf-8')
      res.setHeader('cache-control', 'no-store')
      return res.end(cleanupScript(await listRemoved()))
    }

    if (resource === 'design' && method === 'PUT') return res.json(await saveDesign(body))

    if (resource === 'sets') {
      if (method === 'PUT') return res.json(await saveSet(body))
      if (method === 'DELETE') return res.json(await deleteSet(req.query.id))
    }

    if (resource === 'files') {
      if (method === 'PUT') return res.json(await saveFile(body))
      if (method === 'DELETE') return res.json(await deleteFile(req.query.id))
    }

    // Browser-side problems (like a preview that couldn't be made) are written
    // to the Vercel function log so they can be looked up later.
    if (resource === 'log' && method === 'POST') {
      console.warn('[print-hub client]', JSON.stringify(body).slice(0, 2000))
      return res.json({ ok: true })
    }

    if (resource === 'folder' && method === 'POST') return res.json(await changeFolder(body))
    if (resource === 'move-files' && method === 'POST') return res.json(await moveToFolder(body))
    if (resource === 'delete-files' && method === 'POST') return res.json(await deleteFiles(body.ids, body.macCleanup !== false))
    if (resource === 'removed' && method === 'POST') return res.json(await markRemoved(body.ids))
    if (resource === 'trash-files' && method === 'POST') return res.json(await trashFiles(body.ids))
    if (resource === 'restore-files' && method === 'POST') return res.json(await restoreFiles(body.ids))
    if (resource === 'empty-trash' && method === 'POST') return res.json(await emptyTrash())
    if (resource === 'link-sync' && method === 'POST') return res.json(await requestScan())

    if (resource === 'thumb' && method === 'PUT') return res.json(await saveThumb(body))

    if (resource === 'attach' && method === 'POST') return res.json(await attachFile(body.id, body.pathname))

    if (resource === 'upload' && method === 'POST') {
      if (!blobOn()) throw httpError(503, 'File storage (Vercel Blob) is not turned on')
      const checkPath = (pathname) => { if (!String(pathname).startsWith(BLOB_PREFIX)) throw httpError(400, 'Bad file path') }
      if (blobToken()) {
        const { handleUpload } = await import('@vercel/blob/client')
        const result = await handleUpload({
          body,
          request: req,
          token: blobToken(),
          onBeforeGenerateToken: async (pathname) => {
            checkPath(pathname)
            return { maximumSizeInBytes: MAX_FILE_BYTES, addRandomSuffix: true }
          },
        })
        return res.json(result)
      }
      // Stores without a token (BLOB_STORE_ID): hand the browser a presigned upload address
      const { handleUploadPresigned } = await import('@vercel/blob/client')
      const { issueSignedToken } = await import('@vercel/blob')
      const result = await handleUploadPresigned({
        body,
        request: req,
        getSignedToken: async (pathname) => {
          checkPath(pathname)
          const token = await issueSignedToken({ pathname: '*', operations: ['put'], maximumSizeInBytes: MAX_FILE_BYTES })
          return { token, urlOptions: { maximumSizeInBytes: MAX_FILE_BYTES, addRandomSuffix: true } }
        },
      })
      return res.json(result)
    }

    if (resource === 'local-file' && method === 'PUT') {
      const buf = await readRaw(req, MAX_FILE_BYTES)
      return res.json(await saveLocal(req.query.id, String(req.query.name || ''), buf))
    }

    const kinds = { printers: ['printer', savePrinter], materials: ['material', saveMaterial], projects: ['project', saveProject], spools: ['spool', saveSpool] }
    if (kinds[resource]) {
      const [kind, save] = kinds[resource]
      if (method === 'PUT') return res.json(await save(body))
      if (method === 'DELETE') return res.json(await deleteProfile(kind, req.query.id))
    }

    return res.status(404).json({ error: 'Not found' })
  } catch (e) {
    if (!e.status) console.error(e)
    return res.status(e.status || 500).json({ error: e.status ? e.message : 'Server error' })
  }
}
