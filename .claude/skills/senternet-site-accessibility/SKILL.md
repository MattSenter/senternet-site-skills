---
name: senternet-site-accessibility
description: Bring a marketing site to WCAG 2.2 AA (the standard behind ADA, Section 508, and EN 301 549 claims) and prove it. Builds in the baseline patterns (skip link, visible focus, route-change focus and announcement, labelled landmarks, accessible menus, dialogs, carousels and forms, reduced motion, 24 px targets, reflow at 320 px), runs a real-browser audit of every route in every language (axe-core plus a Tab walk, reflow, text spacing, target size, dark-mode contrast and reduced-motion checks axe cannot do), does the manual keyboard and VoiceOver pass that automation cannot replace, fixes what fails, wires the audit into CI, and publishes a localized /accessibility statement that claims only what was tested. Use when the user says "ADA", "WCAG", "accessibility audit", "a11y", "is the site accessible", "screen reader", "keyboard navigation", "accessibility statement", or when building or auditing any Senternet site.
---

# Accessibility: WCAG 2.2 AA for a marketing site

Make the site usable with a keyboard, a screen reader, zoom, and reduced motion, and leave behind evidence: a clean audit report, a manual test record, a CI gate, and a public statement.

**The standard is WCAG 2.2 Level AA.** The ADA names no technical standard for private sites; courts, settlements, the DOJ Title II rule, Section 508, and EN 301 549 all point at WCAG 2.1 AA. 2.2 AA is a superset of 2.1 AA, so meeting it covers every one of those.

**How this relates to the other skills.** `/senternet-site-lighthouse` holds the Lighthouse accessibility score at 98 or higher. That score is a floor, not conformance: Lighthouse runs a subset of axe on one page at one width and cannot press Tab. `/senternet-site-mobile-nav` and `/senternet-site-mobile-forms` build two of the widgets this skill checks. This skill owns everything a score cannot see.

**Three rules.**

1. Never write "ADA compliant", "fully accessible", or "WCAG certified" anywhere. Nobody certifies that. Say the site aims to conform to WCAG 2.2 AA and say what was tested.
2. Reading the source is not a test. Every claim in the report comes from the audit script's output, a screenshot, or a phrase the screen reader spoke.
3. No overlay widgets (accessiBe, UserWay, and the like). They do not produce conformance and they break assistive technology.

## Step 1: Take inventory

Detect the framework track first (`/senternet-site-framework`). Then list, from the code:

- every route, and every language the site ships
- every interactive widget: mobile menu, dropdowns, accordions and FAQ toggles, carousels, tabs, dialogs, toasts, consent banners, copy buttons, language switcher, video or audio
- every form and what happens on success and on error
- anything that moves: scroll reveals, auto-advancing carousels, looping animations, autoplay media

This list is the manual test plan for Step 4.

## Step 2: Build in the baseline

Check each item against the site and add what is missing. Most Senternet sites already have several.

### Page structure

- **Skip link** as the first focusable element in the layout, targeting the main landmark. Hidden until focused, localized in every language.

  ```tsx
  <a
    href="#main"
    className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[100] focus:rounded focus:bg-[var(--color-bg)] focus:px-4 focus:py-2 focus:text-[var(--color-text)]"
  >
    {t('skipToContent')}
  </a>
  …
  <main id="main" tabIndex={-1} className="outline-none">
  ```

  `outline-none` is acceptable on `<main>` only, because it is a programmatic focus target and not a control.
- One `<h1>` per page, headings in order with no skipped levels.
- Landmarks: one `<header>`, one `<main>`, one `<footer>`; every `<nav>` has a distinct `aria-label` ("Main", "Footer", "On this page").
- `<html lang>` matches the page's language on every localized route. Each name in the language switcher carries its own `lang` attribute (`<a lang="de" hrefLang="de">Deutsch</a>`).
- Every route has a unique `<title>` that names the page first.

### Focus

- A visible focus indicator on every control, in light and dark themes, with 3:1 contrast against what is behind it. One global rule covers most of it:

  ```css
  :focus-visible {
    outline: 2px solid var(--color-focus);
    outline-offset: 2px;
  }
  ```

  Search for `outline-none`, `outline: none`, and `outline: 0`. Each one needs a replacement indicator or has to go.
- **The ring must contrast with every background it lands on.** A dark ring vanishes on a dark hero, band, or footer. Give dark sections their own ring colour (`.band :focus-visible { outline-color: var(--color-paper) }`); the 2px offset keeps it clear of light buttons inside them.
- `<main>` is a programmatic focus target, not a control. If the global `:focus-visible` rule outranks its `outline-none`, add `main:focus-visible { outline: none }` so the skip link does not ring the whole page.
- No positive `tabindex`. Focus order follows reading order.
- A sticky header or consent banner must not cover the focused control. Give the scroll container `scroll-padding-top` equal to the sticky header's height.
- **Route changes (Vite track).** A client-side navigation leaves focus on the old link and announces nothing. Add one component inside the router:

  ```tsx
  import { useEffect, useRef, useState } from 'react'
  import { useLocation } from 'react-router'

  export function RouteAnnouncer() {
    const { pathname } = useLocation()
    const first = useRef(true)
    const [message, setMessage] = useState('')
    useEffect(() => {
      if (first.current) {
        first.current = false // never steal focus on the initial load or hydration
        return
      }
      const id = requestAnimationFrame(() => {
        document.getElementById('main')?.focus({ preventScroll: true })
        setMessage(document.title)
      })
      return () => cancelAnimationFrame(id)
    }, [pathname])
    return <div aria-live="polite" aria-atomic="true" className="sr-only">{message}</div>
  }
  ```

  Hash-only changes (in-page anchors) must not trigger it: it keys on `pathname`.

### Widgets

| Widget | Required behavior |
|---|---|
| Disclosure, FAQ toggle, submenu | A `<button>` with `aria-expanded` and `aria-controls`; Enter and Space toggle it. `<details>`/`<summary>` is fine and needs no ARIA. |
| Mobile menu | Toggle button has an accessible name that says open or close; Escape closes it; focus returns to the toggle on close; while open, the page behind is `inert`; while closed, its links are not focusable (`hidden` or `inert`, not just translated off screen). |
| Dialog | Native `<dialog>` with `showModal()`, or `role="dialog"` with `aria-modal`, a label, a focus trap, Escape to close, and focus returned to the opener. |
| Carousel | Previous and next are labelled buttons; anything that auto-advances has a visible pause button, pauses while keyboard focus is inside it, and under `prefers-reduced-motion` starts paused and changes slides instantly (keep a near-zero transition duration instead of `none` if the code waits on `transitionend`). A slide that can take focus must come into view when it does. In a transform-driven carousel, focusing an off-screen slide makes the browser scroll the `overflow: hidden` wrapper, which displaces every slide: reset the wrapper's `scrollLeft` on scroll and move the carousel to the focused slide. Position dots are plain buttons with `aria-current`, not `role="tab"` without panels. |
| Tabs | `role="tablist"`, `tab`, `tabpanel`; arrow keys move between tabs; only the active tab is in the Tab order. |
| Toast, copy confirmation, form result | Rendered into a live region that exists before the message arrives: `role="status"` for confirmations, `role="alert"` for errors. |
| Consent banner | Reachable early in the Tab order, does not trap focus, does not cover focused content. |
| Tooltip or hover card | Also appears on focus, stays while hovered, dismisses with Escape. |

Anything clickable is a `<button>` or an `<a href>`. A `<div onClick>` is a bug.

### Forms

- Every field has a visible `<label>` tied to it. A placeholder is not a label.
- `autocomplete` on every personal field (see `/senternet-site-mobile-forms`).
- Errors are text, not just a red border: set `aria-invalid="true"`, tie the message to the field with `aria-describedby`, and move focus to the first invalid field on submit.
- Success and failure of the submit are announced through a live region.
- Required fields say so in text. Never block paste. One-time codes and license tokens accept paste and password managers (WCAG 3.3.8).
- reCAPTCHA Enterprise score-based keys need no puzzle; keep it that way.

### Content, color, and motion

- Body text contrast 4.5:1, large text and UI component boundaries 3:1, in both themes. Muted text tokens are the usual failure.
- Links inside body text are underlined or otherwise distinguishable without color.
- Images: informative images get alt text that says what the image shows, in the page's language; decorative images get `alt=""`; icons inside labelled controls get `aria-hidden="true"`. No text baked into images when real text will do.
- Video has captions; audio-only content has a transcript.
- Every animation sits behind `prefers-reduced-motion`. Under `reduce`, nothing loops and nothing runs longer than five seconds. No autoplay with sound.
- Targets are at least 24 by 24 CSS px; 44 is the goal for primary controls.
- The page works at 320 px wide with no sideways scroll (wide tables stack or scroll inside their own container) and at 200% zoom. No fixed-height text containers: text spacing overrides must not clip.

## Step 3: Run the automated audit

The audit script ships with this skill at `scripts/a11y-audit.mjs`. It serves the built output itself, opens every route in headless Chrome, and writes `a11y-report/report.md` and `report.json`.

```bash
npm i -D axe-core          # puppeteer is already there for prerendering
npm run build:prod
node <this skill>/scripts/a11y-audit.mjs
```

With no arguments it audits every path in `build/sitemap.xml`, which on a multilingual site means every language. Use `--routes /,/pricing` to iterate on a few pages and `--base http://localhost:3000` to audit a running server. Routes that are not in the sitemap (noindex legal pages, `/from-*` landers, `/activated`, `/restore`) must be passed with `--routes` in a second run: they are still pages people use.

What it checks per route:

| Check | WCAG | How |
|---|---|---|
| axe-core, WCAG 2.0, 2.1, 2.2 A and AA rules | many | at 1440 px and 390 px |
| Contrast in dark mode | 1.4.3 | axe again with `prefers-color-scheme: dark` |
| Skip link | 2.4.1 | first Tab stop must be an in-page link to an element that exists |
| Focus indicator | 2.4.7 | Tabs through the page and compares each control's styles focused and unfocused |
| Focus ring contrast | 2.4.7, 1.4.11 | ring colour against the solid colour behind the control, 3:1 |
| Focus hidden or covered | 2.4.7, 2.4.11 | focused control must be on screen and not under a fixed or sticky element |
| Unreachable and click-only controls | 2.1.1 | focusable controls the Tab walk never reached; pointer-cursor elements that are not focusable |
| Covered controls | 2.5.8 | hit-tests the centre of every control at both widths; one under another layer cannot be clicked even though Tab reaches it |
| Reflow | 1.4.10 | no sideways scroll at 320 px |
| Text spacing | 1.4.12 | applies the WCAG spacing overrides and looks for clipped text |
| Target size | 2.5.8 | controls under 24 by 24 px at phone width |
| Reduced motion | 2.2.2 | looping or long animations and autoplay media that still run under `reduce` |
| Content that moves on its own | 2.2.2 | positions compared six seconds apart with nobody touching the page (a review item: confirm the pause control) |
| Unique titles, matching `lang` | 2.4.2, 3.1.1 | compared across all routes |

Read the report in this order:

1. **Blocking** findings: fix every one and rerun until there are none. The script exits 1 while any remain.
2. **Review** items are heuristics. Look at each one and either fix it or record why it passes (for example, a 20 px tall link that sits in a list with enough spacing around it).
3. **axe "needs review"** is nearly always text over an image or gradient where axe could not compute contrast. Screenshot it and check by eye in both themes.

Fix in shared components and tokens first; one fix there usually clears a finding on every route.

## Step 4: Manual pass

A clean script run finds perhaps half of real problems. This pass is required before the statement is published.

The script and the manual pass check each other. On the first real run (senter.net) the script reported nothing, the keyboard pass found six problems, and two of them turned out to be things the script could have caught. When the manual pass finds something a machine could detect, add the check to `scripts/a11y-audit.mjs` in this skill so the next site gets it for free.

**Keyboard only.** Using the inventory from Step 1, operate every widget and every flow in a real browser without the mouse: open and close the menu, walk a dropdown, expand an FAQ, advance and pause a carousel, open and dismiss a dialog and the consent banner, switch language, submit each form empty and then with a deliberate error. For each: can you reach it, operate it, see where focus is, and get out? After each close, is focus back on the control that opened it? After a route change, does focus move to the main content? Hold focus on a control inside anything that auto-advances for ten seconds: does it stay put? Tab through every slide of a carousel and then look at it: is it still laid out correctly? Capture a screenshot of anything that fails.

A scripted walkthrough counts when it presses real keys in a real browser (Puppeteer `page.keyboard.press`) and you look at the screenshots. Log `document.activeElement`, its position, and its computed outline at each step.

**Zoom.** At 200% browser zoom on a desktop width, nothing overlaps, truncates, or disappears.

**Screen reader.** Test with VoiceOver in Safari on the home page, one long content page, every form, and every widget. `/senternet-app-voiceover` ships `scripts/vo.sh`, which drives the VoiceOver cursor from the shell and prints what was spoken; follow that skill's steps for turning VoiceOver on and restoring the machine afterwards, and tell the user once that the Mac will start talking. Record the spoken phrase for each of these and fix what is wrong:

- the page title on load and after a client-side navigation
- the heading outline (rotor, Headings): does it read like a table of contents?
- the landmarks (rotor, Landmarks): are the navs distinguishable by name?
- every control's name, role, and state ("Open menu, collapsed, button")
- every image's alt text, and silence for decorative ones
- form labels, required state, the error message after a bad submit, and the confirmation after a good one
- toasts and copy confirmations, without moving focus to them
- the language switcher: each language name pronounced in its own language

**Every language.** The script already ran every localized route. By hand, check one long page per language at 320 px (German and other long-word languages overflow where English does not) and confirm that `aria-label`s, alt text, the skip link, and live-region messages are translated. An English `aria-label` on a Japanese page is a failure.

## Step 5: Keep it passing

Copy the script into the site so CI can run it, and gate deploys on it:

```bash
cp <this skill>/scripts/a11y-audit.mjs scripts/a11y-audit.mjs
```

```json
"check:a11y": "node scripts/a11y-audit.mjs"
```

Add `npm run check:a11y` to the site's pre-deploy checks: the deploy workflow after the production build and before the deploy step, or the CI job that already runs the production render when the deploy workflow is kept to deploying only. Add `a11y-report/` to `.gitignore`. New pages are covered automatically once they are in the sitemap. If the site has a routes manifest that includes noindex pages, feed all of it to `--routes` instead (for example `node scripts/a11y-audit.mjs --routes "$(node -e "import('./scripts/routes.mjs').then((m) => console.log(m.ROUTE_PATHS.join(',')))")"`).

Record the rules a future change could break (which class makes a section dark, which element is the route-change focus target) in the site's `AGENTS.md`.

## Step 6: Publish the accessibility statement

Add an `/accessibility` page. Match the site's Privacy and Terms pages for layout, MetaTags import, and voice ("I" for a solo developer, "we" for a team). Write it in every language the site ships, never English only. Weatherling's `/accessibility` page is the reference for a product with an app.

Sections, in this order:

1. **Commitment.** One or two sentences: the site aims to conform to WCAG 2.2 Level AA.
2. **What we do.** The concrete measures that are true for this site: keyboard operation, visible focus, screen reader labelling, contrast in light and dark themes, reduced motion support, reflow at small widths and high zoom.
3. **How it was tested.** The date, the automated audit across every page and language, and the manual keyboard and VoiceOver with Safari pass. Name only what was done.
4. **The app** (only if the product has one). Its accessibility features and where to find them, from the app's real settings. `/senternet-app-voiceover` produces the VoiceOver evidence for a macOS app.
5. **Known limitations.** Real ones only, each with what the person can do instead. Leave the section out if there are none; never pad it.
6. **Feedback.** How to report a barrier (the site's support route or email), what to include (page, browser, assistive technology, what happened), and that you will reply.
7. **Last reviewed** date.

Copy rules: plain language, no legalese, no "ADA compliant", no promise that every assistive technology was verified. Include a sentence like Weatherling's: testing coverage varies by system and input method, and the page is not a claim that every workflow has been verified.

Wire it in like any new page: the three-file rule (`src/App.tsx`, `scripts/prerender.mjs`, `scripts/generate-sitemap.mjs`), a share-image block, and a footer link in the **Legal** group after Privacy and Terms. Keep the page indexable; people search for it. Then rerun the audit so the new page is covered.

## Step 7: Report

Write `docs/accessibility-audit-YYYY-MM-DD.md` in the site repo:

- standard, date, commit, routes and languages covered
- script result (blocking count before and after, with the final `report.md` attached or summarized)
- each review item and its disposition
- the manual record: for each widget and flow, what was done and what happened; for VoiceOver, the spoken phrases
- numbered findings that remain, each with its WCAG criterion, and a checkbox action list

State plainly what was not tested (for example NVDA or JAWS on Windows, TalkBack, voice control). Not tested is not the same as passing.

## Framework: Next.js track

The baseline, the manual pass, the statement content, and the report are unchanged. Differences:

- Run the audit against the production server: `npm run build && npm start`, then `node <this skill>/scripts/a11y-audit.mjs --base http://localhost:3000`. There is no `build/sitemap.xml` to read, so pass `--routes` built from `config/routes.mjs` (all routes, including `indexable: false` ones).
- The skip link and `<main id="main" tabIndex={-1}>` go in `app/layout.tsx`.
- Do not add `RouteAnnouncer`: the App Router announces route changes itself. Verify that with VoiceOver instead of assuming it, and still check that focus lands somewhere sensible after navigation.
- The statement is `app/accessibility/page.tsx` with its own `export const metadata`, plus an entry in `config/routes.mjs`.

See `/senternet-site-framework` for the full convention map.
