import { useCallback, useEffect, useState } from "react";

const STORAGE_KEY = "eunomia.customerPreview";

/**
 * The "Customer view" switch: previews the chat as a customer sees it, with
 * every developer tool hidden. Kept for the browser tab (session storage), so
 * a reload stays in the view the developer chose; a new tab starts with tools.
 */
export function useCustomerPreview(): [boolean, (on: boolean) => void] {
  const [preview, setPreview] = useState(false);
  useEffect(() => {
    setPreview(window.sessionStorage.getItem(STORAGE_KEY) === "on");
  }, []);
  const set = useCallback((on: boolean) => {
    setPreview(on);
    window.sessionStorage.setItem(STORAGE_KEY, on ? "on" : "off");
  }, []);
  return [preview, set];
}
