"use client";
import { useEffect } from "react";

export default function AuditRuntime() {
  useEffect(() => {
    import("../../lib/audit");
  }, []);
  return null;
}
