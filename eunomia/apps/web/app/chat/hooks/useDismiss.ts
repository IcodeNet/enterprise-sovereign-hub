import { useEffect, useRef, type RefObject } from "react";

/**
 * Closes a pop-out when the person clicks or taps outside it, or presses
 * Escape: the behaviour people expect from any menu. `onDismiss` is only
 * called while the pop-out is open, so the listeners cost nothing otherwise.
 */
export function useDismiss<T extends HTMLElement>(
  ref: RefObject<T | null>,
  isOpen: () => boolean,
  onDismiss: () => void,
) {
  const latest = useRef({ isOpen, onDismiss });
  useEffect(() => {
    latest.current = { isOpen, onDismiss };
  });

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const element = ref.current;
      if (!element || !latest.current.isOpen()) return;
      if (event.target instanceof Node && element.contains(event.target)) return;
      latest.current.onDismiss();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && latest.current.isOpen()) latest.current.onDismiss();
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [ref]);
}

/** The same for a native <details> pop-out: closing means removing its open attribute. */
export function useDetailsDismiss(ref: RefObject<HTMLDetailsElement | null>) {
  useDismiss(
    ref,
    () => ref.current?.open === true,
    () => {
      if (ref.current) ref.current.open = false;
    },
  );
}
