import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';

export const DOMINO_EASE = [0.22, 1, 0.36, 1] as const;

export function useDominoReducedMotion(): boolean {
  const osReduced = useReducedMotion();
  const [appReduced, setAppReduced] = useState(() =>
    typeof document !== 'undefined' && document.documentElement.classList.contains('reduced-motion')
  );

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const observer = new MutationObserver(() => {
      setAppReduced(document.documentElement.classList.contains('reduced-motion'));
    });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    return () => observer.disconnect();
  }, []);

  return Boolean(osReduced || appReduced);
}

interface RevealProps {
  children: React.ReactNode;
  className?: string;
  delay?: number;
  y?: number;
  inView?: boolean;
}

export function Reveal({ children, className, delay = 0, y = 14, inView = false }: RevealProps) {
  const reduced = useDominoReducedMotion();
  if (reduced) {
    return <div className={className}>{children}</div>;
  }

  if (inView) {
    return (
      <motion.div
        className={className}
        initial={{ opacity: 0, y }}
        whileInView={{ opacity: 1, y: 0 }}
        viewport={{ once: true, amount: 0.15 }}
        transition={{ duration: 0.42, delay, ease: DOMINO_EASE }}
      >
        {children}
      </motion.div>
    );
  }

  return (
    <motion.div
      className={className}
      initial={{ opacity: 0, y }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.34, delay, ease: DOMINO_EASE }}
    >
      {children}
    </motion.div>
  );
}

interface StaggerGroupProps {
  children: React.ReactNode;
  className?: string;
  stagger?: number;
  inView?: boolean;
}

export function StaggerGroup({ children, className, stagger = 0.055, inView = false }: StaggerGroupProps) {
  const reduced = useDominoReducedMotion();
  if (reduced) {
    return <div className={className}>{children}</div>;
  }

  const variants = {
    hidden: {},
    visible: {
      transition: {
        staggerChildren: stagger,
      },
    },
  };

  if (inView) {
    return (
      <motion.div
        className={className}
        variants={variants}
        initial="hidden"
        whileInView="visible"
        viewport={{ once: true, amount: 0.12 }}
      >
        {children}
      </motion.div>
    );
  }

  return (
    <motion.div className={className} variants={variants} initial="hidden" animate="visible">
      {children}
    </motion.div>
  );
}

export function StaggerItem({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  const reduced = useDominoReducedMotion();
  if (reduced) {
    return <div className={className}>{children}</div>;
  }

  return (
    <motion.div
      className={className}
      variants={{
        hidden: { opacity: 0, y: 12 },
        visible: { opacity: 1, y: 0, transition: { duration: 0.34, ease: DOMINO_EASE } },
      }}
    >
      {children}
    </motion.div>
  );
}

interface AnimatedNumberProps {
  value: number;
  className?: string;
  prefix?: string;
  suffix?: string;
  decimals?: number;
  durationMs?: number;
}

/**
 * Smoothly animates between real deterministic numeric values.
 * Never fabricates or extrapolates values; snaps immediately under reduced motion.
 */
export function AnimatedNumber({
  value,
  className,
  prefix = '',
  suffix = '',
  decimals = 0,
  durationMs = 380,
}: AnimatedNumberProps) {
  const reduced = useDominoReducedMotion();
  const [display, setDisplay] = useState(value);
  const prevRef = useRef(value);

  useEffect(() => {
    if (reduced || prevRef.current === value) {
      prevRef.current = value;
      setDisplay(value);
      return;
    }

    const from = prevRef.current;
    const to = value;
    const start = performance.now();
    let frameId = 0;

    const tick = (now: number) => {
      const progress = Math.min(1, (now - start) / durationMs);
      const eased = 1 - Math.pow(1 - progress, 3);
      setDisplay(from + (to - from) * eased);
      if (progress < 1) {
        frameId = requestAnimationFrame(tick);
      } else {
        prevRef.current = to;
        setDisplay(to);
      }
    };

    frameId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frameId);
  }, [value, reduced, durationMs]);

  const formatted = decimals > 0 ? display.toFixed(decimals) : Math.round(display).toString();
  return (
    <span className={`tabular-metric ${className ?? ''}`}>
      {prefix}
      {formatted}
      {suffix}
    </span>
  );
}

interface ModalPresenceProps {
  open: boolean;
  onClose: () => void;
  children: React.ReactNode;
  maxWidthClass?: string;
  align?: 'center' | 'top';
}

export function ModalPresence({
  open,
  onClose,
  children,
  maxWidthClass = 'max-w-lg',
  align = 'center',
}: ModalPresenceProps) {
  const reduced = useDominoReducedMotion();

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          className={`fixed inset-0 z-50 flex justify-center glass-overlay p-4 ${
            align === 'top' ? 'items-start pt-[10vh]' : 'items-center'
          }`}
          initial={reduced ? { opacity: 1 } : { opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={reduced ? { opacity: 0 } : { opacity: 0 }}
          transition={{ duration: 0.18, ease: DOMINO_EASE }}
          onClick={onClose}
        >
          <motion.div
            className={`w-full ${maxWidthClass}`}
            initial={reduced ? { opacity: 1 } : { opacity: 0, scale: 0.97, y: 10 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.97, y: 6 }}
            transition={{ duration: 0.22, ease: DOMINO_EASE }}
            onClick={(e) => e.stopPropagation()}
          >
            {children}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
