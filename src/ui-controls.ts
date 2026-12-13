import type { Html } from "@effect/ui/html"

interface ActionStyle {
  readonly className?: string
  readonly variant?: "primary" | "secondary" | "nominal" | "emergency" | "monolith"
}

export function actionButton<Msg>(h: Html.H<Msg>, message: NoInfer<Msg>, { className, variant = "secondary" }: ActionStyle = {}) {
  return h.button.class(["eu-btn", className].filter(Boolean).join(" "))
    .attrs({ type: "button", "data-variant": variant }).on("click", message)
}

export function pressedButton<Msg>(h: Html.H<Msg>, message: NoInfer<Msg>, pressed: boolean, className?: string) {
  return h.button.class(["eu-toggle", className].filter(Boolean).join(" "))
    .attrs({ type: "button", "aria-pressed": pressed && "true" || "false" }).on("click", message)
}

export function controlGroup<Msg>(h: Html.H<Msg>, label: string, className?: string) {
  return h.div.class(["eu-toggle-group", className].filter(Boolean).join(" ")).attrs({ role: "group", "aria-label": label })
}
