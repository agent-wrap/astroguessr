import type { Html } from "@effect/ui/html"

interface DropdownOption<Msg> {
  readonly value: string
  readonly label: string
  readonly message: Msg
  readonly disabled?: boolean
}

interface DropdownProps<Msg> {
  readonly id: string
  readonly label: string
  readonly value?: string
  readonly placeholder?: string
  readonly disabled?: boolean
  readonly className?: string
  readonly options: readonly DropdownOption<Msg>[]
}

function present(value: boolean | undefined) {
  if (value) return ""
  return undefined
}

export function cockpitDropdown<Msg>(h: Html.H<Msg>, props: DropdownProps<NoInfer<Msg>>) {
  const { id, label, value, placeholder = "Choose…", className, options } = props
  const labelId = `${id}-label`, valueId = `${id}-value`, listId = `${id}-list`
  const selected = options.find(option => option.value === value)
  const disabled = props.disabled || !options.some(option => !option.disabled)
  if (!("showPopover" in HTMLElement.prototype)) return h.label.class(["cockpit-dropdown", className].filter(Boolean).join(" ")).children(
    h.span.class("cockpit-dropdown-label").children(label),
    h.select.key(value ?? placeholder).attrs({ id, disabled: present(disabled), class: "cockpit-dropdown-trigger" })
      .value(value ?? "").on("change", ({ value: next }) => {
        const option = options.find(option => option.value === next)
        if (value === undefined) {
          const field = document.getElementById(id)
          if (field instanceof HTMLSelectElement) field.selectedIndex = 0
        }
        return option?.message
      }).children(
        value === undefined && h.option.attrs({ value: "", disabled: "" }).children(placeholder),
        ...options.map(option => h.option.attrs({ value: option.value, disabled: present(option.disabled) }).children(option.label))),
  )
  return h.div.class(["cockpit-dropdown", className].filter(Boolean).join(" ")).children(
    h.span.class("cockpit-dropdown-label").attr("id", labelId).children(label),
    h.button.class("cockpit-dropdown-trigger").attrs({
      type: "button", "aria-haspopup": "listbox", "aria-expanded": "false",
      "aria-controls": listId, "aria-labelledby": `${labelId} ${valueId}`,
      disabled: present(disabled),
    }).children(
      h.span.attr("id", valueId).children(selected?.label ?? placeholder),
      h.span.class("cockpit-dropdown-caret").attr("aria-hidden", "true"),
    ),
    h.div.class("cockpit-dropdown-list").attrs({
      id: listId, popover: "manual", role: "listbox", tabindex: "-1", "aria-labelledby": labelId,
    }).children(...options.map((option, index) => h.button.key(option.value).class("cockpit-dropdown-option")
      .attrs({
        id: `${listId}-${index}`, type: "button", tabindex: "-1", role: "option",
        "aria-selected": (option.value === value && "true") || "false",
        "aria-disabled": (option.disabled && "true") || undefined,
        disabled: present(option.disabled),
      })
      .on("click", option.message)
      .children(h.span.children(option.label)))),
  )
}

interface OpenDropdown {
  readonly trigger: HTMLButtonElement
  readonly list: HTMLElement
  active: HTMLButtonElement | undefined
  query: string
  lastKey: number
}

function enabledOptions(list: HTMLElement) {
  return Array.from(list.querySelectorAll<HTMLButtonElement>("button[role=option]:not(:disabled)"))
}

function activate(dropdown: OpenDropdown, option: HTMLButtonElement | undefined) {
  dropdown.active?.removeAttribute("data-active")
  dropdown.active = option
  if (!option) {
    dropdown.list.removeAttribute("aria-activedescendant")
    return
  }
  option.setAttribute("data-active", "")
  dropdown.list.setAttribute("aria-activedescendant", option.id)
  const optionBox = option.getBoundingClientRect(), listBox = dropdown.list.getBoundingClientRect()
  if (optionBox.top < listBox.top + 1) dropdown.list.scrollTop += optionBox.top - listBox.top - 1
  else if (optionBox.bottom > listBox.bottom - 1) dropdown.list.scrollTop += optionBox.bottom - listBox.bottom + 1
}

function position({ trigger, list }: OpenDropdown, view: Window) {
  const { left, top, bottom, width } = trigger.getBoundingClientRect()
  const vp = view.visualViewport
  const x = vp?.offsetLeft ?? 0, y = vp?.offsetTop ?? 0
  const viewportWidth = vp?.width ?? view.document.documentElement.clientWidth
  const viewportHeight = vp?.height ?? view.document.documentElement.clientHeight
  const edge = 8, gap = 4
  const below = y + viewportHeight - bottom - edge - gap
  const above = top - y - edge - gap
  const popupWidth = Math.max(0, Math.min(Math.max(192, width), viewportWidth - 2 * edge))
  list.style.width = `${popupWidth}px`
  const desiredHeight = Math.min(list.scrollHeight + 2, 288)
  const openAbove = below < desiredHeight && above > below
  let availableHeight = below
  if (openAbove) availableHeight = above
  const height = Math.max(0, Math.min(availableHeight, desiredHeight))
  list.style.maxHeight = `${height}px`
  list.style.left = `${Math.max(x + edge, Math.min(left, x + viewportWidth - edge - popupWidth))}px`
  let popupTop = bottom + gap
  if (openAbove) popupTop = top - gap - height
  list.style.top = `${Math.max(y + edge, popupTop)}px`
}

function initialOption(dropdown: OpenDropdown, fromEnd: boolean) {
  const options = enabledOptions(dropdown.list)
  const selected = options.find(option => option.getAttribute("aria-selected") === "true")
  if (selected) return selected
  if (fromEnd) return options.at(-1)
  return options[0]
}

export function bindCockpitDropdowns(root: HTMLElement) {
  const document = root.ownerDocument, view = document.defaultView
  if (!view) return () => {}
  const listeners = new AbortController()
  const { signal } = listeners
  let open: OpenDropdown | undefined

  function close(restore: boolean) {
    if (!open) return
    const { trigger, list } = open
    activate(open, undefined)
    open = undefined
    trigger.setAttribute("aria-expanded", "false")
    if (restore && trigger.isConnected && !trigger.disabled) trigger.focus({ preventScroll: true })
    if (list.matches(":popover-open")) list.hidePopover()
  }

  function toggle(trigger: HTMLButtonElement, fromEnd = false) {
    if (!view || trigger.disabled) return
    if (open?.trigger === trigger) {
      close(true)
      return
    }
    close(false)
    const id = trigger.getAttribute("aria-controls")
    const list = id && document.getElementById(id)
    if (!(list instanceof HTMLElement) || list.parentElement !== trigger.parentElement ||
      typeof list.showPopover !== "function") return
    list.showPopover()
    open = { trigger, list, active: undefined, query: "", lastKey: 0 }
    trigger.setAttribute("aria-expanded", "true")
    position(open, view)
    list.focus({ preventScroll: true })
    activate(open, initialOption(open, fromEnd))
  }

  function triggerAt(target: EventTarget | null): HTMLButtonElement | undefined {
    if (!(target instanceof Element)) return
    const trigger = target.closest(".cockpit-dropdown-trigger")
    if (trigger instanceof HTMLButtonElement && root.contains(trigger)) return trigger
    return undefined
  }

  view.addEventListener("pointerdown", event => {
    if (open && event.target instanceof Node && !open.list.contains(event.target) &&
      !open.trigger.contains(event.target)) close(false)
  }, { signal, capture: true })
  view.addEventListener("focusin", event => {
    if (open && event.target instanceof Node && !open.list.contains(event.target) &&
      !open.trigger.contains(event.target)) close(false)
  }, { signal, capture: true })
  view.addEventListener("click", event => {
    if (!(event.target instanceof Element)) return
    const trigger = triggerAt(event.target)
    if (trigger) toggle(trigger)
    else if (open) {
      const option = event.target.closest(".cockpit-dropdown-option")
      if (option instanceof HTMLButtonElement && open.list.contains(option) && !option.disabled) close(true)
    }
  }, { signal, capture: true })
  view.addEventListener("keydown", event => {
    if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return
    const trigger = triggerAt(event.target)
    if (!open && trigger && (event.key === "ArrowDown" || event.key === "ArrowUp" ||
      event.key === " " || event.key === "Enter")) {
      event.preventDefault()
      event.stopImmediatePropagation()
      toggle(trigger, event.key === "ArrowUp")
      return
    }
    if (!open || !(event.target instanceof Node) || !open.list.contains(event.target)) return
    event.stopImmediatePropagation()
    if (event.key === "Tab") {
      close(true)
      return
    }
    if (event.key === "Escape") {
      event.preventDefault()
      close(true)
      return
    }
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault()
      open.active?.click()
      return
    }
    const options = enabledOptions(open.list)
    const index = options.findIndex(option => option === open?.active)
    if (event.key === "ArrowDown" || event.key === "ArrowUp" || event.key === "Home" || event.key === "End") {
      event.preventDefault()
      let next = Math.min(index + 1, options.length - 1)
      if (event.key === "ArrowUp") next = Math.max(0, index - 1)
      if (event.key === "Home") next = 0
      if (event.key === "End") next = options.length - 1
      activate(open, options[next])
      open.query = ""
      return
    }
    if (event.key.length !== 1 || !options.length) return
    event.preventDefault()
    const key = event.key.toLocaleLowerCase()
    if (event.timeStamp - open.lastKey > 650) open.query = ""
    open.lastKey = event.timeStamp
    if (open.query !== key) open.query += key
    const offset = index + (open.query.length === 1 && 1 || 0)
    for (let i = 0; i < options.length; i++) {
      const option = options[(i + Math.max(0, offset)) % options.length]
      if (option?.textContent?.trim().toLocaleLowerCase().startsWith(open.query)) {
        activate(open, option)
        break
      }
    }
  }, { signal, capture: true })

  function reposition(event: Event) {
    if (!view || !open || event.target === open.list) return
    position(open, view)
  }

  const observer = new MutationObserver(records => {
    if (!open || !view) return
    if (!root.contains(open.list) || !root.contains(open.trigger) || open.trigger.disabled) {
      close(false)
      return
    }
    const { list, trigger } = open
    if (!records.some(record => list.contains(record.target) || trigger.contains(record.target))) return
    if (!list.contains(open.active ?? null) || open.active?.disabled) activate(open, initialOption(open, false))
    if (open.trigger.getAttribute("aria-expanded") !== "true") open.trigger.setAttribute("aria-expanded", "true")
    if (open.active && open.list.getAttribute("aria-activedescendant") !== open.active.id) {
      open.list.setAttribute("aria-activedescendant", open.active.id)
    }
    position(open, view)
  })
  observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ["disabled", "aria-selected", "id"] })
  view.addEventListener("resize", reposition, { signal })
  view.addEventListener("scroll", reposition, { signal, capture: true })
  view.visualViewport?.addEventListener("resize", reposition, { signal })
  view.visualViewport?.addEventListener("scroll", reposition, { signal })

  return () => {
    close(false)
    observer.disconnect()
    listeners.abort()
  }
}
