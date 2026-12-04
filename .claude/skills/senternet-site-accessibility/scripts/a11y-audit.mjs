#!/usr/bin/env node
// WCAG 2.2 AA audit of a built site, in a real browser.
//
//   cd <site> && node <skill>/scripts/a11y-audit.mjs [options]
//
//   --dir build            built output to serve (default: build, then out, then dist)
//   --base <url>           audit a running server instead of serving --dir
//   --routes /,/about      routes to audit (default: every path in <dir>/sitemap.xml, else /)
//   --out a11y-report      where report.json and report.md go
//   --axe <path>           path to axe.min.js (default: axe-core from the site's node_modules)
//   --concurrency 3        pages audited at once
//   --no-fail              always exit 0
//
// Per route it runs axe-core (WCAG 2.0/2.1/2.2 A and AA) at desktop and phone
// widths and again in dark mode for contrast, then the checks axe cannot do:
// a real Tab walk (skip link, focus indicator and its contrast, focus hidden or
// covered, unreachable controls, controls hidden under another layer), reflow at 320 px, text-spacing overrides, 24 px
// target size, motion under prefers-reduced-motion, content that moves on its own,
// and unique titles and matching lang
// across routes. Run it from the site root: puppeteer and axe-core resolve from
// the site's node_modules.
//
// "fail" items block a WCAG claim. "review" items are heuristics a person (or
// agent) has to look at before they count either way.

import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'

const args = process.argv.slice(2)
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`)
  return i === -1 ? fallback : args[i + 1]
}
const flag = (name) => args.includes(`--${name}`)

const cwd = process.cwd()
const require = createRequire(path.join(cwd, 'package.json'))
const resolveOrDie = (id, hint) => {
  try {
    return require.resolve(id)
  } catch {
    console.error(`Cannot find ${id} from ${cwd}. ${hint}`)
    process.exit(2)
  }
}

const dir = path.resolve(opt('dir', ['build', 'out', 'dist'].find((d) => fs.existsSync(path.join(cwd, d))) ?? 'build'))
const outDir = path.resolve(opt('out', 'a11y-report'))
const concurrency = Number(opt('concurrency', 3))
const axePath = opt('axe') ?? resolveOrDie('axe-core/axe.min.js', 'Run: npm i -D axe-core')
const axeSource = fs.readFileSync(axePath, 'utf8')
const puppeteer = (await import(pathToFileURL(resolveOrDie('puppeteer', 'Run: npm i -D puppeteer')).href)).default

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.avif': 'image/avif', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.woff': 'font/woff',
  '.xml': 'application/xml', '.txt': 'text/plain; charset=utf-8', '.webmanifest': 'application/manifest+json',
  '.mp4': 'video/mp4', '.webm': 'video/webm',
}

function serve(root) {
  const isFile = (f) => fs.existsSync(f) && fs.statSync(f).isFile()
  const server = http.createServer((req, res) => {
    const p = decodeURIComponent(new URL(req.url, 'http://x').pathname)
    const f = path.join(root, p)
    if (!f.startsWith(root)) return res.writeHead(403).end()
    let hit = [f, path.join(f, 'index.html'), `${f}.html`].find(isFile)
    let status = 200
    if (!hit) {
      status = 404
      hit = [path.join(root, '404.html'), path.join(root, 'index.html')].find(isFile)
    }
    if (!hit) return res.writeHead(404).end()
    res.writeHead(status, { 'content-type': MIME[path.extname(hit)] ?? 'application/octet-stream' })
    fs.createReadStream(hit).pipe(res)
  })
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)))
}

function sitemapRoutes() {
  const f = path.join(dir, 'sitemap.xml')
  if (!fs.existsSync(f)) return ['/']
  const locs = [...fs.readFileSync(f, 'utf8').matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)].map((m) => new URL(m[1]).pathname)
  return locs.length ? [...new Set(locs)] : ['/']
}

let server = null
let base = opt('base')
if (!base) {
  if (!fs.existsSync(dir)) {
    console.error(`No built output at ${dir}. Build the site first or pass --base.`)
    process.exit(2)
  }
  server = await serve(dir)
  base = `http://127.0.0.1:${server.address().port}`
}
base = base.replace(/\/$/, '')
const routes = opt('routes') ? opt('routes').split(',').map((r) => r.trim()).filter(Boolean) : sitemapRoutes()

const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// ---- in-page helpers (serialized into the page) ---------------------------

const installHelpers = () => {
  if (window.__a11y) return
  const desc = (el) => {
    if (!el || el === document.body) return 'body'
    let s = el.tagName.toLowerCase()
    if (el.id) s += `#${el.id}`
    else if (typeof el.className === 'string' && el.className.trim()) s += '.' + el.className.trim().split(/\s+/).slice(0, 3).join('.')
    const label = (el.getAttribute('aria-label') || el.innerText || el.textContent || el.getAttribute('alt') || el.getAttribute('name') || '').trim().replace(/\s+/g, ' ').slice(0, 40)
    return label ? `${s} "${label}"` : s
  }
  const fadingIn = (n) => n.getAnimations().some((a) => {
    const t = a.effect?.getComputedTiming()
    return a.playState !== 'finished' && t && Number.isFinite(t.endTime) && t.endTime <= 5000
  })
  const visible = (el) => {
    const r = el.getBoundingClientRect()
    if (r.width < 1 || r.height < 1) return false
    // Catches content inside a closed <details> and content-visibility: hidden.
    if (el.checkVisibility && !el.checkVisibility()) return false
    for (let n = el; n && n !== document.documentElement; n = n.parentElement) {
      const cs = getComputedStyle(n)
      if (cs.visibility === 'hidden' || cs.display === 'none') return false
      // Opacity 0 hides it, unless it is on its way in: an entrance fade caught at its
      // first frame is not a finding, and headless Chrome stops advancing animations
      // while the display is asleep.
      if (Number(cs.opacity) === 0 && !fadingIn(n)) return false
    }
    return true
  }
  const SEL = 'a[href],button,input:not([type=hidden]),select,textarea,summary,[tabindex],[role=button],[role=link],[contenteditable=""],[contenteditable=true]'
  const tabbables = () => [...document.querySelectorAll(SEL)].filter((el) => !el.disabled && el.tabIndex >= 0 && !el.closest('[inert]') && visible(el))
  const hasOutline = (cs) => cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0
  const focusStyle = (el) => {
    const cs = getComputedStyle(el)
    // An outline's colour and offset only count when an outline is actually drawn.
    const outline = hasOutline(cs) ? [cs.outlineStyle, cs.outlineWidth, cs.outlineColor, cs.outlineOffset].join(' ') : 'none'
    return [outline, ...['boxShadow', 'backgroundColor', 'color', 'textDecorationLine', 'textDecorationColor', 'borderTopColor', 'borderBottomColor',
      'borderLeftColor', 'borderRightColor', 'borderBottomWidth', 'opacity', 'transform', 'filter'].map((k) => cs[k])].join('|')
  }
  // Computed colours can come back as oklch(), lab() or color(); paint one pixel and
  // read it back so every syntax ends up as sRGB.
  const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true })
  const rgba = (c) => {
    const m = /^rgba?\(/.test(c) && c.match(/[\d.]+/g)
    if (m) return [+m[0], +m[1], +m[2], m[3] === undefined ? 1 : +m[3]]
    if (!ctx || !c) return null
    ctx.clearRect(0, 0, 1, 1)
    ctx.fillStyle = '#000'
    ctx.fillStyle = c
    ctx.fillRect(0, 0, 1, 1)
    const d = ctx.getImageData(0, 0, 1, 1).data
    return [d[0], d[1], d[2], d[3] / 255]
  }
  const lum = ([r, g, b]) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b) }
  const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05) }
  // The solid colour behind an element's focus ring, or null when an image or gradient is in the way.
  const backdrop = (el) => {
    for (let n = el.parentElement; n; n = n.parentElement) {
      const cs = getComputedStyle(n)
      if (cs.backgroundImage !== 'none') return null
      const c = rgba(cs.backgroundColor)
      if (c && c[3] > 0.9) return c
    }
    return [255, 255, 255, 1]
  }
  window.__a11y = { desc, visible, tabbables, focusStyle, hasOutline, rgba, contrast, backdrop, SEL, seen: new Map(), last: null }
}

const tabStep = () => {
  const A = window.__a11y
  const out = { issues: [] }
  // The element focused on the previous step is unfocused now: compare its styles.
  if (A.last && A.last.el.isConnected && A.last.el !== document.activeElement) {
    const before = A.last.style
    const after = A.focusStyle(A.last.el)
    const parentChanged = A.last.parentStyle !== (A.last.el.parentElement ? A.focusStyle(A.last.el.parentElement) : '')
    if (before === after && !parentChanged && A.last.wasVisible) {
      out.issues.push({ sc: '2.4.7', level: 'fail', check: 'focus-indicator', msg: `No visible focus indicator: ${A.last.d}` })
    }
  }
  const el = document.activeElement
  if (!el || el === document.body || el === document.documentElement) return { ...out, done: true }
  if (A.seen.has(el)) return { ...out, done: true }
  const d = A.desc(el)
  A.seen.set(el, d)
  out.d = d
  out.first = A.seen.size === 1
  if (out.first) {
    const href = el.getAttribute('href') || ''
    out.skipLink = el.tagName === 'A' && href.startsWith('#') && href.length > 1 && !!document.getElementById(decodeURIComponent(href.slice(1)))
  }
  if (el.tabIndex > 0) out.issues.push({ sc: '2.4.3', level: 'fail', check: 'positive-tabindex', msg: `tabindex=${el.tabIndex} overrides the natural focus order: ${d}` })
  const r = el.getBoundingClientRect()
  const wasVisible = A.visible(el) && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth
  if (!wasVisible) {
    out.issues.push({ sc: '2.4.7', level: 'fail', check: 'focus-hidden', msg: `Focus lands on a control that is not visible on screen: ${d}` })
  } else {
    const cx = Math.min(Math.max(r.left + r.width / 2, 0), innerWidth - 1)
    const cy = Math.min(Math.max(r.top + r.height / 2, 0), innerHeight - 1)
    const top = document.elementFromPoint(cx, cy)
    if (top && !el.contains(top) && !top.contains(el)) {
      let cover = top
      while (cover && !['fixed', 'sticky'].includes(getComputedStyle(cover).position)) cover = cover.parentElement
      if (cover) out.issues.push({ sc: '2.4.11', level: 'fail', check: 'focus-obscured', msg: `Focused control is covered by ${A.desc(cover)}: ${d}` })
    }
  }
  const cs = getComputedStyle(el)
  if (wasVisible && A.hasOutline(cs) && cs.boxShadow === 'none') {
    const ring = A.rgba(cs.outlineColor)
    const behind = A.backdrop(el)
    if (ring && behind && A.contrast(ring, behind) < 3) {
      out.issues.push({ sc: '2.4.7', level: 'fail', check: 'focus-ring-contrast', msg: `Focus ring ${cs.outlineColor} has ${A.contrast(ring, behind).toFixed(1)}:1 contrast against the rgb(${behind.slice(0, 3).join(', ')}) behind it (needs 3:1): ${d}` })
    }
  }
  A.last = { el, d, wasVisible, style: A.focusStyle(el), parentStyle: el.parentElement ? A.focusStyle(el.parentElement) : '' }
  return out
}

const afterWalk = () => {
  const A = window.__a11y
  const issues = []
  const missed = A.tabbables().filter((el) => !A.seen.has(el))
  if (missed.length) {
    issues.push({ sc: '2.1.1', level: 'review', check: 'unreached', msg: `${missed.length} focusable control(s) never received focus in the Tab walk: ${missed.slice(0, 5).map(A.desc).join('; ')}` })
  }
  const clickOnly = [...document.querySelectorAll('div,span,li,img,svg,p,td')].filter((el) => {
    if (!A.visible(el) || el.closest(A.SEL) || el.querySelector(A.SEL)) return false
    return getComputedStyle(el).cursor === 'pointer' && getComputedStyle(el.parentElement).cursor !== 'pointer'
  })
  if (clickOnly.length) {
    issues.push({ sc: '2.1.1', level: 'review', check: 'click-only', msg: `${clickOnly.length} element(s) look clickable but are not keyboard focusable: ${clickOnly.slice(0, 5).map(A.desc).join('; ')}` })
  }
  return issues
}

const textSpacing = () => {
  const A = window.__a11y
  const style = document.createElement('style')
  style.textContent = '*{line-height:1.5!important;letter-spacing:.12em!important;word-spacing:.16em!important}p{margin-bottom:2em!important}'
  document.head.appendChild(style)
  const clipped = [...document.querySelectorAll('body *')].filter((el) => {
    if (el.clientWidth <= 1 || el.clientHeight <= 1 || !A.visible(el)) return false
    if (![...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) return false
    const cs = getComputedStyle(el)
    const clipsY = ['hidden', 'clip'].includes(cs.overflowY) && el.scrollHeight > el.clientHeight + 2
    const clipsX = ['hidden', 'clip'].includes(cs.overflowX) && el.scrollWidth > el.clientWidth + 2 && cs.textOverflow !== 'ellipsis'
    return clipsY || clipsX
  })
  style.remove()
  return clipped.length
    ? [{ sc: '1.4.12', level: 'review', check: 'text-spacing', msg: `${clipped.length} element(s) clip text once WCAG text spacing is applied: ${clipped.slice(0, 5).map(A.desc).join('; ')}` }]
    : []
}

const targetSize = () => {
  const A = window.__a11y
  const small = [...document.querySelectorAll(A.SEL)].filter((el) => {
    if (el.disabled || el.tabIndex < 0 || !A.visible(el)) return false
    const r = el.getBoundingClientRect()
    // Half a pixel of tolerance: sub-pixel layout makes 23.6 flip between runs.
    if (r.width >= 23.5 && r.height >= 23.5) return false
    // Exception: a link inside a sentence.
    const p = el.parentElement
    if (getComputedStyle(el).display.startsWith('inline') && p && (p.innerText ?? p.textContent ?? '').trim().length > (el.innerText ?? el.textContent ?? '').trim().length + 10) return false
    return true
  })
  return small.length
    ? [{ sc: '2.5.8', level: 'review', check: 'target-size', msg: `${small.length} target(s) under 24 by 24 CSS px (passes only if each has 24 px of clear spacing): ${small.slice(0, 6).map((el) => { const r = el.getBoundingClientRect(); return `${A.desc(el)} ${Math.round(r.width)}x${Math.round(r.height)}` }).join('; ')}` }]
    : []
}

// A control that sits under another layer cannot be clicked or tapped, even though
// the keyboard still reaches it. Hit-test every control.
//
// A link that wraps onto two lines has one box per line, and the centre of its
// bounding box can land on whatever sits between them, so test the centre of each
// line box and only call the control covered when none of them can be hit.
const covered = async () => {
  const A = window.__a11y
  const hits = []
  // With a modal open (a first-visit tour, a consent dialog) everything behind it is
  // covered on purpose.
  if ([...document.querySelectorAll('[aria-modal="true"], dialog[open]')].some((d) => A.visible(d))) return []
  for (const el of A.tabbables()) {
    el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
    let tested = 0
    let cover = null
    const hit = () => {
      tested = 0
      for (const r of el.getClientRects()) {
        if (r.width < 1 || r.height < 1) continue
        const x = r.left + r.width / 2
        const y = r.top + r.height / 2
        if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) continue
        tested++
        const top = document.elementFromPoint(x, y)
        if (!top || el.contains(top) || top.contains(el) || top.closest('label')?.contains(el)) return true
        cover = top
      }
      return false
    }
    let reachable = hit()
    // A sticky row that retracts or a panel still sliding can be in the way for a
    // moment after the scroll: give the layout time to come to rest and look again.
    if (!reachable && tested) {
      await new Promise((r) => setTimeout(r, 250))
      reachable = hit()
    }
    // Stacked panels that come forward when used (a simulated desktop window, a
    // card fan) cover their own controls until then. If focusing the control
    // brings it to the front it is reachable, so judge it in that state.
    if (!reachable && tested) {
      el.focus({ preventScroll: true })
      reachable = hit()
      el.blur()
    }
    if (tested && !reachable) hits.push(`${A.desc(el)} is under ${A.desc(cover)}`)
  }
  scrollTo(0, 0)
  return hits.length
    ? [{ sc: '2.5.8', level: 'fail', check: 'covered-control', msg: `${hits.length} control(s) are covered by another element at ${innerWidth} px wide and cannot be clicked: ${hits.slice(0, 4).join('; ')}` }]
    : []
}

const reflow = () => {
  const A = window.__a11y
  const vw = document.documentElement.clientWidth
  if (document.documentElement.scrollWidth <= vw + 1) return []
  const contained = (el) => {
    for (let n = el.parentElement; n && n !== document.body; n = n.parentElement) {
      if (['auto', 'scroll', 'hidden', 'clip'].includes(getComputedStyle(n).overflowX)) return true
    }
    return false
  }
  const wide = [...document.querySelectorAll('body *')].filter((el) => A.visible(el) && el.getBoundingClientRect().right > vw + 1 && !contained(el))
  const deepest = wide.filter((el) => !wide.some((o) => o !== el && el.contains(o)))
  return [{ sc: '1.4.10', level: 'fail', check: 'reflow', msg: `Page scrolls sideways at 320 px (content is ${document.documentElement.scrollWidth} px wide). Widest: ${deepest.slice(0, 5).map(A.desc).join('; ') || 'not identified'}` }]
}

const motion = () => {
  const A = window.__a11y
  const issues = []
  const running = document.getAnimations().filter((a) => {
    if (a.playState !== 'running' || !a.effect) return false
    const t = a.effect.getComputedTiming()
    return t.iterations === Infinity || t.endTime > 5000
  })
  const names = [...new Set(running.map((a) => `${a.animationName || a.transitionProperty || 'animation'} on ${A.desc(a.effect.target)}`))]
  if (names.length) issues.push({ sc: '2.2.2', level: 'fail', check: 'reduced-motion', msg: `${names.length} long or looping animation(s) still run under prefers-reduced-motion: ${names.slice(0, 5).join('; ')}` })
  const media = [...document.querySelectorAll('video[autoplay],audio[autoplay]')].filter((m) => !m.paused)
  if (media.length) issues.push({ sc: '2.2.2', level: 'fail', check: 'autoplay', msg: `${media.length} autoplaying media element(s) keep playing under prefers-reduced-motion: ${media.slice(0, 3).map(A.desc).join('; ')}` })
  return issues
}

// Content that moves with nobody touching the page: a script-driven carousel or ticker
// never shows up as a looping CSS animation. Compare where things are, six seconds apart.
const autoMotion = async () => {
  const A = window.__a11y
  const snap = () => new Map([...document.querySelectorAll('body *')].filter(A.visible).map((el) => { const r = el.getBoundingClientRect(); return [el, `${Math.round(r.left)},${Math.round(r.top)},${Math.round(r.width)},${Math.round(r.height)}`] }))
  scrollTo(0, 0)
  await new Promise((r) => setTimeout(r, 500))
  const before = snap()
  await new Promise((r) => setTimeout(r, 6000))
  const after = snap()
  const moved = [...before].filter(([el, pos]) => el.isConnected && after.has(el) && after.get(el) !== pos).map(([el]) => el)
  const outer = moved.filter((el) => !moved.some((o) => o !== el && o.contains(el)))
  return outer.length
    ? [{ sc: '2.2.2', level: 'review', check: 'auto-motion', msg: `Content moves on its own, with reduced motion requested. It needs a visible, keyboard-operable pause control (and ideally stays still under reduced motion): ${outer.slice(0, 3).map(A.desc).join('; ')}` }]
    : []
}

const runAxe = async (o) => {
  // Text caught halfway through a fade-in reads as low contrast. Wait for entrance
  // animations before axe runs, and if it still reports something while one is in
  // flight (a tour or toast that opened on a timer), wait and run it once more.
  const entering = () => document.getAnimations().filter((a) => {
    const t = a.effect?.getComputedTiming()
    return a.playState === 'running' && t && Number.isFinite(t.endTime) && t.endTime <= 5000
  })
  const settled = () => Promise.race([Promise.allSettled(entering().map((a) => a.finished)), new Promise((res) => setTimeout(res, 3000))])
  await settled()
  let r = await window.axe.run(document, o)
  if (r.violations.length && entering().length) {
    await settled()
    r = await window.axe.run(document, o)
  }
  const slim = (v) => ({
    id: v.id, impact: v.impact, help: v.help, helpUrl: v.helpUrl,
    sc: v.tags.filter((t) => /^wcag\d{3,}$/.test(t)).map((t) => t.slice(4).split('').join('.').replace(/^(\d)\.(\d)\.(.*)$/, (_, a, b, c) => `${a}.${b}.${c.replace(/\./g, '')}`)),
    nodes: v.nodes.length,
    samples: v.nodes.slice(0, 4).map((n) => ({ target: n.target.join(' '), why: (n.failureSummary || '').split('\n').slice(1, 3).join(' ').trim().slice(0, 240) })),
  })
  return { violations: r.violations.map(slim), incomplete: r.incomplete.map(slim) }
}

// Focus scrolls the control into view; with scroll-behavior: smooth that takes a while.
const settle = async () => {
  const onScreen = () => {
    const el = document.activeElement
    if (!el || el === document.body) return true
    const r = el.getBoundingClientRect()
    return r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth
  }
  let last = -1
  let still = 0
  for (let i = 0; i < 40; i++) {
    still = scrollY === last ? still + 1 : 0
    last = scrollY
    // Done once the scroll has stopped and the control is on screen; give up waiting
    // for an off-screen control after about half a second of no movement.
    if (still >= 2 && (onScreen() || still >= 12)) break
    await new Promise((r) => setTimeout(r, 40))
  }
}

const scrollThrough = async () => {
  // Jump, never glide: with scroll-behavior: smooth the page can still be on its way
  // back to the top when the checks start, and they then measure a half-scrolled page.
  const st = document.createElement('style')
  st.textContent = '*{scroll-behavior:auto!important}'
  document.head.appendChild(st)
  const step = Math.max(200, innerHeight - 100)
  for (let y = 0; y < document.documentElement.scrollHeight; y += step) {
    scrollTo(0, y)
    await new Promise((r) => setTimeout(r, 60))
  }
  scrollTo(0, 0)
  for (let i = 0; i < 20 && scrollY !== 0; i++) await new Promise((r) => setTimeout(r, 50))
  await new Promise((r) => setTimeout(r, 150))
  // Scrolling sets off scroll-reveal fades. Let them finish (three seconds at most)
  // so axe measures the settled colours, not text caught half faded in. Looping and
  // long animations are left alone for the motion check.
  const entering = document.getAnimations().filter((a) => {
    const t = a.effect?.getComputedTiming()
    return a.playState === 'running' && t && Number.isFinite(t.endTime) && t.endTime <= 5000
  })
  await Promise.race([Promise.allSettled(entering.map((a) => a.finished)), new Promise((r) => setTimeout(r, 3000))])
}

// ---- driver ---------------------------------------------------------------

async function open(browser, route, { width, height, dark = false, reduce = false }) {
  // A context of its own, so a language or consent choice one route stores cannot
  // redirect or restyle the next.
  const context = await browser.createBrowserContext()
  const page = await context.newPage()
  page.once('close', () => context.close().catch(() => {}))
  await page.setBypassCSP(true)
  await page.setViewport({ width, height })
  await page.emulateMediaFeatures([
    { name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' },
    { name: 'prefers-reduced-motion', value: reduce ? 'reduce' : 'no-preference' },
  ])
  const res = await page.goto(base + route, { waitUntil: 'networkidle2', timeout: 45000 }).catch((e) => ({ error: e }))
  if (res?.error) throw new Error(`could not load ${route}: ${res.error.message}`)
  await sleep(400)
  await page.evaluate(scrollThrough)
  await page.evaluate(installHelpers)
  await page.evaluate(axeSource)
  return { page, status: res?.status() }
}

async function auditRoute(browser, route) {
  const out = { route, axe: [], incomplete: [], issues: [] }
  const addAxe = (r, where) => {
    for (const v of r.violations) out.axe.push({ ...v, where })
    for (const v of r.incomplete) out.incomplete.push({ ...v, where })
  }

  // Desktop, light: axe, keyboard walk, text spacing.
  let { page, status } = await open(browser, route, { width: 1440, height: 900 })
  out.status = status
  Object.assign(out, await page.evaluate(() => ({ title: document.title.trim(), lang: document.documentElement.lang })))
  addAxe(await page.evaluate(runAxe, { runOnly: { type: 'tag', values: AXE_TAGS } }), 'desktop')
  await page.evaluate(() => {
    scrollTo(0, 0)
    document.activeElement?.blur?.()
  })
  let stops = 0
  for (let i = 0; i < 300; i++) {
    await page.keyboard.press('Tab')
    await page.evaluate(settle)
    const s = await page.evaluate(tabStep)
    out.issues.push(...s.issues)
    if (s.first && !s.skipLink) out.issues.push({ sc: '2.4.1', level: 'fail', check: 'skip-link', msg: `First Tab stop is not a skip link to the main content (it is ${s.d})` })
    if (s.done) break
    stops++
  }
  out.tabStops = stops
  if (stops === 0) out.issues.push({ sc: '2.1.1', level: 'review', check: 'no-tab-stops', msg: 'Tab reached no controls on this page' })
  out.issues.push(...(await page.evaluate(afterWalk)))
  out.issues.push(...(await page.evaluate(covered)))
  out.issues.push(...(await page.evaluate(textSpacing)))
  await page.close()

  // Desktop, dark, reduced motion: contrast again, plus motion.
  ;({ page } = await open(browser, route, { width: 1440, height: 900, dark: true, reduce: true }))
  addAxe(await page.evaluate(runAxe, { runOnly: { type: 'rule', values: ['color-contrast'] } }), 'desktop dark')
  out.issues.push(...(await page.evaluate(motion)))
  out.issues.push(...(await page.evaluate(autoMotion)))
  await page.close()

  // Phone: axe, target size, then reflow at 320.
  ;({ page } = await open(browser, route, { width: 390, height: 844 }))
  addAxe(await page.evaluate(runAxe, { runOnly: { type: 'tag', values: AXE_TAGS } }), 'phone')
  out.issues.push(...(await page.evaluate(targetSize)))
  out.issues.push(...(await page.evaluate(covered)))
  await page.setViewport({ width: 320, height: 640 })
  await sleep(300)
  out.issues.push(...(await page.evaluate(reflow)))
  await page.close()
  return out
}

// One browser per worker: a background tab throttles timers and stops animating, which
// skews the focus, scroll and motion checks. Each page here is its browser's only tab.
const launch = () => puppeteer.launch({
  headless: true,
  args: [
    '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding',
    // Chrome refuses to start sandboxed as root, which is how CI containers run.
    ...(process.getuid?.() === 0 || process.env.CI ? ['--no-sandbox', '--disable-setuid-sandbox'] : []),
  ],
})
const withTimeout = (p, ms, what) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`${what} timed out after ${ms / 1000}s`)), ms))])
const results = []
const queue = [...routes]
console.log(`Auditing ${routes.length} route(s) at ${base}`)
await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
  let browser = await launch()
  for (let route = queue.shift(); route !== undefined; route = queue.shift()) {
    try {
      // One retry on a fresh browser: a busy machine or a dropped connection kills
      // a page now and then, and that is not a finding.
      const r = await withTimeout(auditRoute(browser, route), 180000, route).catch(async (e) => {
        console.log(`… ${route}  retrying after: ${e.message}`)
        await browser.close().catch(() => {})
        browser = await launch()
        return withTimeout(auditRoute(browser, route), 180000, route)
      })
      results.push(r)
      const fails = r.axe.length + r.issues.filter((i) => i.level === 'fail').length
      console.log(`${fails ? '✗' : '✓'} ${route}  axe ${r.axe.length}  checks ${r.issues.length}  tab stops ${r.tabStops}`)
    } catch (e) {
      results.push({ route, error: e.message, axe: [], incomplete: [], issues: [{ sc: '', level: 'fail', check: 'load', msg: e.message }] })
      console.log(`✗ ${route}  ${e.message}`)
      await browser.close().catch(() => {})
      browser = await launch()
    }
  }
  await browser.close()
}))
server?.close()
results.sort((a, b) => routes.indexOf(a.route) - routes.indexOf(b.route))

// Cross-route checks: unique titles (2.4.2) and lang that matches a locale prefix (3.1.1).
const cross = []
const byTitle = new Map()
// Two languages can share a word ("Créditos" in Spanish and Portuguese), so titles
// only have to be unique within a language.
const titleKey = (r) => `${(r.lang || '').toLowerCase()}\n${r.title}`
for (const r of results) if (r.title !== undefined) byTitle.set(titleKey(r), [...(byTitle.get(titleKey(r)) ?? []), r.route])
for (const [key, rs] of byTitle) {
  const title = key.split('\n')[1]
  if (!title) cross.push({ sc: '2.4.2', level: 'fail', check: 'title', msg: `No <title>: ${rs.join(', ')}` })
  else if (rs.length > 1) cross.push({ sc: '2.4.2', level: 'fail', check: 'title', msg: `Title "${title}" is shared by ${rs.join(', ')}` })
}
for (const r of results) {
  const m = r.route.match(/^\/([a-z]{2})(?:-[a-zA-Z]{2,4})?(?:\/|$)/)
  if (m && r.lang && r.lang.slice(0, 2).toLowerCase() !== m[1]) cross.push({ sc: '3.1.1', level: 'fail', check: 'lang', msg: `${r.route} declares lang="${r.lang}"` })
}

// ---- report ---------------------------------------------------------------

const group = (items, key) => {
  const m = new Map()
  for (const it of items) m.set(key(it), [...(m.get(key(it)) ?? []), it])
  return m
}
const routeList = (rs) => { const u = [...new Set(rs)]; return u.length > 8 ? `${u.slice(0, 8).join(', ')} and ${u.length - 8} more` : u.join(', ') }

const axeAll = results.flatMap((r) => r.axe.map((v) => ({ ...v, route: r.route })))
const incompleteAll = results.flatMap((r) => r.incomplete.map((v) => ({ ...v, route: r.route })))
const issuesAll = [...results.flatMap((r) => r.issues.map((i) => ({ ...i, route: r.route }))), ...cross.map((i) => ({ ...i, route: '(all routes)' }))]
const fails = issuesAll.filter((i) => i.level === 'fail')
const reviews = issuesAll.filter((i) => i.level === 'review')
const failCount = group(axeAll, (v) => v.id).size + group(fails, (i) => i.check).size

const md = []
md.push('# Accessibility audit (WCAG 2.2 AA)', '')
md.push(`Routes: ${results.length}. Blocking findings: ${failCount}. Review items: ${group(reviews, (i) => i.check).size}. axe "needs review": ${group(incompleteAll, (v) => v.id).size}.`, '')
md.push('Automated checks cannot prove conformance. A clean run means the manual pass in the skill is still owed.', '')
md.push('## Blocking: axe-core violations', '')
if (!axeAll.length) md.push('None.', '')
for (const [id, vs] of group(axeAll, (v) => v.id)) {
  const v = vs[0]
  md.push(`### ${id} (${v.impact}, SC ${v.sc.join(', ') || 'n/a'})`, '', `${v.help}. ${v.helpUrl}`, '', `Routes: ${routeList(vs.map((x) => `${x.route} [${x.where}]`))}`, '')
  const seen = new Set()
  for (const s of vs.flatMap((x) => x.samples)) {
    if (seen.has(s.target) || seen.size >= 6) continue
    seen.add(s.target)
    md.push(`- \`${s.target}\` ${s.why}`)
  }
  md.push('')
}
const section = (title, items) => {
  md.push(`## ${title}`, '')
  if (!items.length) md.push('None.', '')
  for (const [check, is] of group(items, (i) => i.check)) {
    md.push(`### ${check} (SC ${is[0].sc || 'n/a'})`, '')
    for (const [msg, same] of group(is, (i) => i.msg)) md.push(`- ${msg} (${routeList(same.map((x) => x.route))})`)
    md.push('')
  }
}
section('Blocking: keyboard, reflow, motion, titles, language', fails)
section('Review: heuristics to confirm by hand', reviews)
md.push('## axe "needs review"', '', 'axe could not decide (usually text over an image or gradient). Check each by eye.', '')
if (!incompleteAll.length) md.push('None.', '')
for (const [id, vs] of group(incompleteAll, (v) => v.id)) md.push(`- ${id}: ${vs.reduce((n, v) => n + v.nodes, 0)} node(s) on ${routeList(vs.map((x) => x.route))}`)
md.push('')

fs.mkdirSync(outDir, { recursive: true })
fs.writeFileSync(path.join(outDir, 'report.json'), JSON.stringify({ base, routes: results, cross }, null, 2))
fs.writeFileSync(path.join(outDir, 'report.md'), md.join('\n'))
console.log(`\n${failCount} blocking finding(s), ${group(reviews, (i) => i.check).size} review item(s). Report: ${path.join(outDir, 'report.md')}`)
// In CI the report file is gone with the runner, so put what blocked into the log.
if (failCount) {
  console.log('\nBlocking:')
  for (const [id, vs] of group(axeAll, (v) => v.id)) {
    console.log(`- axe ${id} (${routeList(vs.map((v) => `${v.route} [${v.where}]`))})`)
    for (const smp of vs[0].samples.slice(0, 3)) console.log(`    ${smp.target}: ${smp.why}`)
  }
  for (const [check, is] of group(fails, (i) => i.check)) {
    console.log(`- ${check} (${routeList(is.map((i) => i.route))})`)
    for (const m of [...new Set(is.map((i) => i.msg))].slice(0, 3)) console.log(`    ${m}`)
  }
}
process.exit(failCount && !flag('no-fail') ? 1 : 0)
