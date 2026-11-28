import { SOLID_ANGLE, driverSI } from './physics.js'
import { applyDvc } from './elements.js'
import { NODE_HANDLES } from '../schema/version.js'
import { allTerminals, liveWires, netsOf, chTerm, nodeTerm, isCustom, unitsOf, coilsOf, driverStatus, GROUND } from '../schema/wires.js'
import { normalizeDsp, isFlat } from '../schema/dsp.js'
import { channelNames } from '../nodeNames.js'

const SPACE_LABELS = { free: '4π', half: '2π', quarter: 'π', eighth: 'π/2', anechoic: 'ρc' }

const val = (v, unit) => `${Number(Number(v).toPrecision(3))} ${unit}`

function canvas() {
  const cells = {}
  const nets = new Map()
  let next = 2
  let grounds = 0
  const used = new Set()
  const net = (key) => {
    if (!nets.has(key)) nets.set(key, next++)
    return nets.get(key)
  }
  const ground = () => {
    const n = next++
    cells[`gnd${++grounds}`] = { type: 'gnd', port_directions: { A: 'input' }, connections: { A: [n] } }
    return n
  }
  const uniq = (name) => {
    let n = name
    while (used.has(n)) n += '\u200b'
    used.add(n)
    return n
  }
  const add = (name, type, inputs, outputs, value) => {
    const n = uniq(name)
    const port_directions = {}
    const connections = {}
    for (const [p, k] of inputs) { port_directions[p] = 'input'; connections[p] = [k] }
    for (const [p, k] of outputs) { port_directions[p] = 'output'; connections[p] = [k] }
    cells[n] = { type: type === 'box' ? n : type, port_directions, connections, attributes: value ? { value } : {} }
  }
  return { cells, net, ground, add }
}

const part = (c, type, name, value, a, b) => c.add(name, type, [['A', a]], [['B', b]], value)

function radiation(c, space, at) {
  if (!(space in SOLID_ANGLE) && space !== 'anechoic') return
  c.add(`Radiation ${SPACE_LABELS[space]}`, 'box', [['in', at]], [['gnd', c.ground()]])
}

function movingSystem(c, tag, from, m, front, rear) {
  const a = c.net(Symbol('m'))
  const b = c.net(Symbol('m'))
  part(c, 'l_v', `${tag}Mms`, val(m.Mms, 'g'), from, a)
  part(c, 'c_v', `${tag}Cms`, val(m.Cms, 'mm/N'), a, b)
  let end = b
  if (m.Rms > 0) {
    end = c.net(Symbol('m'))
    part(c, 'r_v', `${tag}Rms`, val(m.Rms, 'N·s/m'), b, end)
  }
  c.add(`${tag}Sd ${val(m.Sd, 'cm²')}`, 'box', [['u', end], ['ref', c.ground()]], [['front', front], ['rear', rear]])
}

export function equivalentCircuit(proj) {
  const c = canvas()
  const nodes = proj.nodes || []
  const byId = new Map(nodes.map((n) => [n.id, n]))

  const parent = new Map()
  const find = (k) => {
    if (!parent.has(k)) parent.set(k, k)
    let r = k
    while (parent.get(r) !== r) r = parent.get(r)
    parent.set(k, r)
    return r
  }
  const join = (a, b) => parent.set(find(a), find(b))
  const handlesOf = (n) => [...(NODE_HANDLES[n.type] || []), ...(n.params?.taps || []).map((t) => `tap:${t.id}`)]
  const connected = new Set()
  for (const e of proj.edges || []) {
    if (!byId.has(e.source) || !byId.has(e.target)) continue
    const a = `${e.source}:${e.sourceHandle}`
    const b = `${e.target}:${e.targetHandle}`
    join(a, b)
    connected.add(a)
    connected.add(b)
  }
  for (const n of nodes) {
    if (n.type !== 'chamber') continue
    for (const h of handlesOf(n)) join(`${n.id}:in`, `${n.id}:${h}`)
  }
  const air = (id, h) => c.net(`a:${find(`${id}:${h}`)}`)
  const isOpen = (id, h) => !connected.has(`${id}:${h}`)

  const wiring = proj.wiring || {}
  const terms = allTerminals(wiring, nodes)
  const wnets = netsOf(liveWires(wiring.wires, terms), terms)
  const wire = (t) => {
    const k = wnets.get(t) ?? t
    return k === GROUND ? c.ground() : c.net(`e:${k}`)
  }

  const loaded = new Set([...driverStatus(wiring, nodes).values()].flatMap((s) => s.channels))
  const names = channelNames(wiring.channels)
  const master = Math.pow(10, (Number(wiring.masterDb) || 0) / 20)
  for (const ch of wiring.channels || []) {
    if (!loaded.has(ch.id)) continue
    const label = names[ch.id] || ch.id
    let at = wire(chTerm(ch.id, '+'))
    if (Number(ch.outputOhms) > 0) {
      const pre = c.net(Symbol('ch'))
      part(c, 'r_v', `${label} Rg`, val(ch.outputOhms, 'Ω'), pre, at)
      at = pre
    }
    const dsp = normalizeDsp(ch.dsp)
    if (dsp.on !== false && !isFlat(dsp)) {
      const pre = c.net(Symbol('ch'))
      c.add(`${label} DSP`, 'box', [['in', pre]], [['out', at]])
      at = pre
    }
    c.add(label, 'v', [['+', at]], [['-', c.ground()]], val(Number(ch.volts) * master, 'V'))
  }

  const drivers = nodes.filter((n) => n.type === 'driver')
  for (const n of nodes) {
    const p = n.params || {}
    const label = p.label || n.type
    if (n.type === 'driver') {
      const tag = drivers.length > 1 ? `${label} ` : ''
      const front = air(n.id, 'front')
      const rear = air(n.id, 'rear')
      const units = isCustom(p)
        ? Array.from({ length: unitsOf(p) }, (_, i) => ({ u: i + 1, d: driverSI({ ...p, count: 1, wiring: 'parallel', dvc: null }), coils: coilsOf(p) }))
        : [{ u: 0, d: driverSI(applyDvc(p)), coils: [''] }]
      for (const { u, d, coils } of units) {
        const ut = units.length > 1 ? `${tag}#${u} ` : tag
        const k = coils.length
        let mech = c.ground()
        coils.forEach((coil, i) => {
          const ct = k > 1 ? `${ut}${'AB'[i]} ` : ut
          const ep = wire(nodeTerm(n.id, u ? `${u}${coil}` : '', '+'))
          const em = wire(nodeTerm(n.id, u ? `${u}${coil}` : '', '-'))
          const x1 = c.net(Symbol('e'))
          const x2 = c.net(Symbol('e'))
          part(c, 'r_v', `${ct}Re`, val(d.Re / k, 'Ω'), ep, x1)
          let x3 = x2
          if (d.L2 > 0 && d.R2 > 0) x3 = c.net(Symbol('e'))
          part(c, 'l_v', d.LeExp < 0.999 ? `${ct}Le (jω)^${Number(d.LeExp.toPrecision(3))}` : `${ct}Le`, val((d.Le / (k * k)) * 1e3, 'mH'), x1, x3)
          if (x3 !== x2) {
            part(c, 'l_v', `${ct}L2`, val((d.L2 / (k * k)) * 1e3, 'mH'), x3, x2)
            part(c, 'r_v', `${ct}R2`, val(d.R2 / (k * k), 'Ω'), x3, x2)
          }
          const force = c.net(Symbol('m'))
          c.add(`${ct}Bl ${val(d.Bl / k, 'T·m')}`, 'box', [['i+', x2], ['i-', em]], [['F+', force], ['F-', mech]])
          mech = force
        })
        movingSystem(c, ut, mech, { Mms: d.Mms * 1e3, Cms: d.Cms * 1e3, Rms: d.Rms, Sd: d.Sd * 1e4 }, front, rear)
      }
      for (const face of ['front', 'rear']) if (isOpen(n.id, face)) radiation(c, 'half', air(n.id, face))
    } else if (n.type === 'pr') {
      const count = Math.max(1, Math.round(p.count || 1))
      movingSystem(c, `${label} `, c.ground(), {
        Mms: ((p.Mmd || 0) + (p.addedMass || 0)) * count,
        Cms: (p.Cms || 0) / count,
        Rms: (p.Rms || 0) * count,
        Sd: (p.Sd || 0) * count,
      }, air(n.id, 'front'), air(n.id, 'rear'))
      for (const face of ['front', 'rear']) if (isOpen(n.id, face)) radiation(c, 'half', air(n.id, face))
    } else if (n.type === 'chamber') {
      if (!handlesOf(n).some((h) => !isOpen(n.id, h))) continue
      part(c, 'c_v', label, val(p.volume, 'L'), air(n.id, 'in'), c.ground())
    } else if (n.type === 'waveguide') {
      const throat = air(n.id, 'throat')
      const mouth = air(n.id, 'mouth')
      const taps = (p.taps || []).map((t) => [`tap ${t.label || t.id}`, air(n.id, `tap:${t.id}`)])
      const straight = Number(p.S1) === Number(p.S2) && !taps.length
      if (straight) part(c, 'l_v', label, `${val(p.S1, 'cm²')} × ${val(p.length, 'cm')}`, throat, mouth)
      else c.add(`${label}: ${p.flare || 'conical'} ${Number(p.S1)}→${Number(p.S2)} cm², ${Number(p.length)} cm`, 'box', [['throat', throat]], [...taps, ['mouth', mouth]])
      for (const h of ['throat', 'mouth']) if (isOpen(n.id, h)) radiation(c, 'half', h === 'throat' ? throat : mouth)
    } else if (n.type === 'radiation') {
      if (isOpen(n.id, 'in')) continue
      radiation(c, p.space || 'half', air(n.id, 'in'))
    }
  }
  const elements = Object.values(c.cells).filter((x) => x.type !== 'gnd').length
  return { modules: { circuit: { ports: {}, cells: c.cells } }, elements }
}

export async function circuitToSvg(proj, lib) {
  const { modules, elements } = equivalentCircuit(proj)
  if (!elements) throw new Error('The project has nothing to draw.')
  const svg = await lib.render(lib.skin, { modules })
  if (typeof svg !== 'string' || !svg.includes('<svg')) throw new Error('The circuit could not be laid out.')
  return framed(svg)
}

const MARGIN = { side: 20, right: 140 }

function framed(svg) {
  return svg.replace(/<svg([^>]*?) width="([\d.]+)" height="([\d.]+)"([^>]*)>/, (_, a, w, h, b) => {
    const W = Number(w) + MARGIN.side + MARGIN.right
    const H = Number(h) + 2 * MARGIN.side
    return `<svg${a} width="${W}" height="${H}" viewBox="${-MARGIN.side} ${-MARGIN.side} ${W} ${H}"${b}>`
      + `<rect x="${-MARGIN.side}" y="${-MARGIN.side}" width="${W}" height="${H}" fill="#fff" stroke="none"/>`
  })
}
