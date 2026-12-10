"use client";

import React, { useState, useEffect, useCallback } from "react";
import { createPortal } from "react-dom";
import { X, CheckCircle, AlertCircle, Info, AlertTriangle } from "lucide-react";
import styles from "./Toast.module.css";

export type ToastType = "success" | "error" | "warning" | "info";

export interface Toast {
  id: string;
  type: ToastType;
  title: string;
  description?: string;
  duration?: number;
  action?: {
    label: string;
    onClick: () => void;
  };
  persistent?: boolean;
}

interface ToastProviderProps {
  children: React.ReactNode;
  position?: "top-right" | "top-left" | "bottom-right" | "bottom-left" | "top-center" | "bottom-center";
  maxToasts?: number;
}

interface ToastContextValue {
  toasts: Toast[];
  addToast: (toast: Omit<Toast, "id">) => string;
  removeToast: (id: string) => void;
  clearToasts: () => void;
}

const ToastContext = React.createContext<ToastContextValue | null>(null);

export function ToastProvider({
  children,
  position = "bottom-right",
  maxToasts = 5,
}: ToastProviderProps) {
  const [toasts, setToasts] = useState<Toast[]>([]);

  const addToast = useCallback((toast: Omit<Toast, "id">) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
    const newToast = { ...toast, id };
    setToasts((prev) => {
      const updated = [...prev, newToast];
      return updated.slice(-maxToasts);
    });
    return id;
  }, [maxToasts]);

  const removeToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const clearToasts = useCallback(() => {
    setToasts([]);
  }, []);

  const positionClasses = {
    "top-right": styles.topRight,
    "top-left": styles.topLeft,
    "bottom-right": styles.bottomRight,
    "bottom-left": styles.bottomLeft,
    "top-center": styles.topCenter,
    "bottom-center": styles.bottomCenter,
  };

  return (
    <ToastContext.Provider value={{ toasts, addToast, removeToast, clearToasts }}>
      {children}
      {typeof window !== "undefined" && (
        createPortal(
          <div
            className={`${styles.container} ${positionClasses[position]}`}
            role="region"
            aria-live="polite"
            aria-label="Notifications"
          >
            {toasts.map((toast) => (
              <ToastItem key={toast.id} toast={toast} onClose={removeToast} />
            ))}
          </div>,
          document.body
        )
      )}
    </ToastContext.Provider>
  );
}

export function useToast() {
  const context = React.useContext(ToastContext);
  if (!context) {
    throw new Error("useToast must be used within a ToastProvider");
  }
  return context;
}

interface ToastItemProps {
  toast: Toast;
  onClose: (id: string) => void;
}

function ToastItem({ toast, onClose }: ToastItemProps) {
  const [isExiting, setIsExiting] = useState(false);

  useEffect(() => {
    if (!toast.persistent && toast.duration !== 0) {
      const duration = toast.duration ?? 5000;
      const timer = setTimeout(() => {
        setIsExiting(true);
        setTimeout(() => onClose(toast.id), 200);
      }, duration);
      return () => clearTimeout(timer);
    }
  }, [toast, onClose]);

  const iconComponents = {
    success: <CheckCircle size={20} aria-hidden="true" />,
    error: <AlertCircle size={20} aria-hidden="true" />,
    warning: <AlertTriangle size={20} aria-hidden="true" />,
    info: <Info size={20} aria-hidden="true" />,
  };

  const typeClasses = {
    success: styles.success,
    error: styles.error,
    warning: styles.warning,
    info: styles.info,
  };

  return (
    <div
      className={`${styles.toast} ${typeClasses[toast.type]} ${isExiting ? styles.exiting : ""}`}
      role="alert"
      aria-live="assertive"
    >
      <div className={styles.iconWrapper}>
        {iconComponents[toast.type]}
      </div>
      <div className={styles.content}>
        <h4 className={styles.title}>{toast.title}</h4>
        {toast.description && <p className={styles.description}>{toast.description}</p>}
      </div>
      <button
        type="button"
        className={styles.closeButton}
        onClick={() => onClose(toast.id)}
        aria-label="Dismiss notification"
      >
        <X size={16} aria-hidden="true" />
      </button>
      {toast.action && (
        <button
          type="button"
          className={styles.actionButton}
          onClick={() => {
            toast.action?.onClick();
            if (!toast.persistent) onClose(toast.id);
          }}
        >
          {toast.action.label}
        </button>
      )}
    </div>
  );
}

// Hook for easy toast usage
export function useToasts() {
  const { addToast, removeToast, clearToasts } = useToast();

  const success = useCallback(
    (title: string, description?: string, options?: Partial<Toast>) =>
      addToast({ type: "success", title, description, ...options }),
    [addToast]
  );

  const error = useCallback(
    (title: string, description?: string, options?: Partial<Toast>) =>
      addToast({ type: "error", title, description, ...options }),
    [addToast]
  );

  const warning = useCallback(
    (title: string, description?: string, options?: Partial<Toast>) =>
      addToast({ type: "warning", title, description, ...options }),
    [addToast]
  );

  const info = useCallback(
    (title: string, description?: string, options?: Partial<Toast>) =>
      addToast({ type: "info", title, description, ...options }),
    [addToast]
  );

  return { success, error, warning, info, removeToast, clearToasts };
}