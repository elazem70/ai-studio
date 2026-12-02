"use client";

/**
 * useBoxHistory — تاريخ تغيّرات قيمة مربع (صورة/قائمة/نتيجة) مع تراجع/إعادة.
 *
 * يراقب `value` عند كل تغيّر خارجي (رفع، استبدال، نتيجة أداة…) ويسجّل لقطة،
 * و`undo/redo` يعيدان قيمة سابقة عبر `apply` (setter المربع نفسه).
 * التنقل نفسه لا يُسجَّل كتغيّر جديد — فلا يتكرر التاريخ.
 *
 * مثال:
 *   const hist = useBoxHistory(styleResult, setStyleResult, (a, b) => a?.url === b?.url);
 *   <BoxHistoryButtons canUndo={hist.canUndo} … />
 */

import { useCallback, useEffect, useRef, useState } from "react";

const MAX_HISTORY = 30;
const DEFAULT_EQ = <T,>(a: T, b: T) => a === b;

export function useBoxHistory<T>(
  value: T,
  apply: (v: T) => void,
  isEqual?: (a: T, b: T) => boolean
) {
  // مزامنة الدوال عبر تأثير — لا يُسمح بتحديث المراجع أثناء الرندر
  const applyRef = useRef(apply);
  const eqRef = useRef<(a: T, b: T) => boolean>(DEFAULT_EQ);
  useEffect(() => {
    applyRef.current = apply;
    eqRef.current = isEqual ?? DEFAULT_EQ;
  }, [apply, isEqual]);
  // علم التنقل — يُقرأ داخل التأثير فقط (وليس أثناء الرندر)
  const navRef = useRef(false);

  // { hist: اللقطات، idx: موضع القيمة الحالية }
  const [state, setState] = useState<{ hist: T[]; idx: number }>({ hist: [], idx: -1 });

  // تسجيل أي تغيّر خارجي في التاريخ (مع تجاهل لقطات التنقل نفسها)
  useEffect(() => {
    if (navRef.current) {
      navRef.current = false;
      return;
    }
    const eq = eqRef.current;
    setState((s) => {
      if (s.idx >= 0 && eq(s.hist[s.idx], value)) return s;
      const hist = s.hist.slice(0, s.idx + 1);
      hist.push(value);
      while (hist.length > MAX_HISTORY) hist.shift();
      return { hist, idx: hist.length - 1 };
    });
  }, [value]);

  const undo = useCallback(() => {
    if (state.idx <= 0) return;
    const prev = state.hist[state.idx - 1];
    navRef.current = true;
    applyRef.current(prev);
    setState({ hist: state.hist, idx: state.idx - 1 });
  }, [state]);

  const redo = useCallback(() => {
    if (state.idx < 0 || state.idx >= state.hist.length - 1) return;
    const next = state.hist[state.idx + 1];
    navRef.current = true;
    applyRef.current(next);
    setState({ hist: state.hist, idx: state.idx + 1 });
  }, [state]);

  return {
    canUndo: state.idx > 0,
    canRedo: state.idx >= 0 && state.idx < state.hist.length - 1,
    undo,
    redo,
  };
}
