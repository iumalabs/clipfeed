import { cloneElement, type VNode } from "preact";
import { useEffect, useId, useRef, useState } from "preact/hooks";
import { nextTooltipOpen, type TooltipEvent } from "../lib/ui/tooltip.ts";
import { usePrefersReducedMotion, withMotionClass } from "../lib/ui/motion.ts";

export interface TooltipProps {
  text: string;
  trigger: VNode;
}

const TOUCH_QUERY = "(hover: none)";

// Live read, same pattern as motion.ts's usePrefersReducedMotion — doesn't
// need to react to changes (a device's hover capability doesn't flip mid
// session), so a plain lazy-initialized state is enough, no listener.
function useIsTouchDevice(): boolean {
  const [touch] = useState(() => matchMedia(TOUCH_QUERY).matches);
  return touch;
}

// Native buttons keep their own click and keyboard activation. A passive
// trigger (such as the faithfulness badge) can also toggle the tooltip itself.
export function Tooltip({ text, trigger }: TooltipProps) {
  const [open, setOpen] = useState(false);
  const isTouch = useIsTouchDevice();
  const reducedMotion = usePrefersReducedMotion();
  const tooltipId = useId();
  const wrapperRef = useRef<HTMLSpanElement>(null);

  const dispatch = (event: TooltipEvent) =>
    setOpen((prev) => nextTooltipOpen(prev, event, isTouch));

  // Outside-tap / Escape dismiss — only wired up while actually open, same
  // "attach only when needed" convention as AddModal.tsx's Escape listener.
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target as Node)) {
        dispatch("dismiss");
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") dispatch("dismiss");
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const triggerProps = trigger.props as Record<string, unknown>;
  const isButton = trigger.type === "button";
  const mergedClass = [triggerProps.class, "tooltip-trigger"].filter(Boolean).join(" ");
  const description = open && triggerProps["aria-label"] !== text
    ? [triggerProps["aria-describedby"], tooltipId].filter(Boolean).join(" ")
    : triggerProps["aria-describedby"];
  const triggerElement = cloneElement(trigger, {
    ...(!isButton && {
      role: "button",
      tabIndex: 0,
      onClick: () => dispatch("toggle"),
      onKeyDown: (e: KeyboardEvent) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          dispatch("toggle");
        }
      },
    }),
    class: mergedClass,
    "aria-describedby": description,
    onMouseEnter: () => dispatch("pointer-enter"),
    onMouseLeave: () => dispatch("pointer-leave"),
    onFocus: () => dispatch("focus"),
    onBlur: () => dispatch("blur"),
  });

  return (
    <span class="tooltip-wrapper" ref={wrapperRef}>
      {triggerElement}
      {open && (
        <span
          id={tooltipId}
          role="tooltip"
          class={withMotionClass("tooltip-popover", "tooltip-popover--animated", reducedMotion)}
        >
          {text}
        </span>
      )}
    </span>
  );
}
