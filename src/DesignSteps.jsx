// Design steps for one project: Idea -> Concept picture -> 3D model -> Test
// print -> Final. The first three are filled in here; the last two come from
// the project's files (a logged print, a file marked Final).
import { useEffect, useRef, useState } from 'react'

const MAX_SIDE = 900 // concept pictures are shrunk to this many pixels on the long side

// Shrinks a picture in the browser and returns a JPEG data URL
function shrinkImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const img = new Image()
    img.onload = () => {
      const k = Math.min(1, MAX_SIDE / Math.max(img.width, img.height))
      const c = document.createElement('canvas')
      c.width = Math.round(img.width * k); c.height = Math.round(img.height * k)
      const ctx = c.getContext('2d')
      ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, c.width, c.height)
      ctx.drawImage(img, 0, 0, c.width, c.height)
      URL.revokeObjectURL(url)
      resolve(c.toDataURL('image/jpeg', 0.82))
    }
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("That file isn't a picture this browser can open")) }
    img.src = url
  })
}

const fileLabel = (f) => (f.title || f.name) + '.' + f.ext

export default function DesignSteps({ project, files, design, onSave, onOpenFile, showToast }) {
  const [idea, setIdea] = useState(design.idea || '')
  useEffect(() => { setIdea(design.idea || '') }, [design.idea])
  const pickRef = useRef(null)
  const save = (patch) => onSave({ idea: design.idea || '', image: design.image || '', modelFileId: design.modelFileId || '', ...patch })

  const model = files.find((f) => f.id === design.modelFileId) || null
  const printed = files.filter((f) => f.prints && f.prints.length)
  const lastPrint = printed.flatMap((f) => f.prints).sort((a, b) => b.date - a.date)[0]
  const finals = files.filter((f) => f.stage === 'final')

  const steps = [
    { key: 'idea', label: 'Idea', done: !!(design.idea || '').trim() },
    { key: 'concept', label: 'Concept picture', done: !!design.image },
    { key: 'model', label: '3D model', done: !!model },
    { key: 'test', label: 'Test print', done: printed.length > 0 },
    { key: 'final', label: 'Final', done: finals.length > 0 },
  ]
  const doneCount = steps.filter((x) => x.done).length
  const next = steps.find((x) => !x.done)
  const [open, setOpen] = useState(doneCount < steps.length)

  const onPicture = async (e) => {
    const file = e.target.files && e.target.files[0]
    e.target.value = ''
    if (!file) return
    try {
      const image = await shrinkImage(file)
      await save({ image })
      showToast('Concept picture saved')
    } catch (err) { showToast(err.message || "Couldn't use that picture") }
  }

  return (
    <section className="ph-design" aria-label={`Design steps for ${project.name}`}>
      <button className="ph-design-head" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <span className="ph-design-title">Design steps</span>
        <span className="ph-design-bar" aria-hidden="true">
          {steps.map((x) => <span key={x.key} className={x.done ? 'is-done' : ''} />)}
        </span>
        <span className="ph-mono ph-design-count">{doneCount} of {steps.length}</span>
        <span className="ph-design-next">{next ? `Next: ${next.label}` : 'All steps done'}</span>
        <span className="ph-design-chev" aria-hidden="true">{open ? '▴' : '▾'}</span>
      </button>

      {open && (
        <ol className="ph-design-steps">
          <li className={steps[0].done ? 'is-done' : ''}>
            <div className="ph-design-step-name"><span className="ph-design-dot">{steps[0].done ? '✓' : '1'}</span>Idea</div>
            <textarea className="ph-input ph-notes" rows={2} value={idea} placeholder="What it's for, rough size, must-haves"
              onChange={(e) => setIdea(e.target.value)} onBlur={() => { if (idea !== (design.idea || '')) save({ idea }) }} />
          </li>

          <li className={steps[1].done ? 'is-done' : ''}>
            <div className="ph-design-step-name"><span className="ph-design-dot">{steps[1].done ? '✓' : '2'}</span>Concept picture</div>
            <div className="ph-design-row">
              {design.image && <img className="ph-design-img" src={design.image} alt={`Concept picture for ${project.name}`} />}
              <div className="ph-design-actions">
                <button className="ph-btn-sm" onClick={() => pickRef.current && pickRef.current.click()}>{design.image ? 'Change picture' : 'Add picture'}</button>
                {design.image && <button className="ph-btn-sm" onClick={() => save({ image: '' })}>Remove</button>}
                <span className="ph-hint">A sketch, a photo or a Meshy picture of what you're making.</span>
              </div>
              <input ref={pickRef} type="file" accept="image/*" hidden onChange={onPicture} />
            </div>
          </li>

          <li className={steps[2].done ? 'is-done' : ''}>
            <div className="ph-design-step-name"><span className="ph-design-dot">{steps[2].done ? '✓' : '3'}</span>3D model</div>
            {files.length ? (
              <div className="ph-design-row">
                <select className="ph-proj-select" value={model ? model.id : ''} onChange={(e) => save({ modelFileId: e.target.value })} aria-label="3D model file">
                  <option value="">Pick the model file…</option>
                  {files.map((f) => <option key={f.id} value={f.id}>{fileLabel(f)}</option>)}
                </select>
                {model && <button className="ph-btn-sm" onClick={() => onOpenFile(model.id)}>Open</button>}
              </div>
            ) : <span className="ph-hint">Add the model's file to this project, then pick it here.</span>}
          </li>

          <li className={steps[3].done ? 'is-done' : ''}>
            <div className="ph-design-step-name"><span className="ph-design-dot">{steps[3].done ? '✓' : '4'}</span>Test print</div>
            <span className="ph-hint">{lastPrint
              ? `${printed.reduce((n, f) => n + f.prints.length, 0)} logged · last one: ${lastPrint.result}${lastPrint.printer ? ' on ' + lastPrint.printer : ''}`
              : 'Done when you log a print on any file in this project.'}</span>
          </li>

          <li className={steps[4].done ? 'is-done' : ''}>
            <div className="ph-design-step-name"><span className="ph-design-dot">{steps[4].done ? '✓' : '5'}</span>Final</div>
            {finals.length
              ? <div className="ph-design-row">{finals.map((f) => <button key={f.id} className="ph-btn-sm ph-btn-final" onClick={() => onOpenFile(f.id)}>✓ {fileLabel(f)}</button>)}</div>
              : <span className="ph-hint">Done when a file in this project is marked Final.</span>}
          </li>
        </ol>
      )}
    </section>
  )
}
