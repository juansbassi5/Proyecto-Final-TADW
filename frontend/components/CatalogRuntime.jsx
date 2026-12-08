"use client";
import { useEffect } from "react";

export default function CatalogRuntime() {
  useEffect(() => {
    import("../lib/catalog");
  }, []);
  return null;
}
