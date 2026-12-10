"use client";

import React from "react";
import styles from "./Progress.module.css";

interface ProgressProps {
  value: number;
  max?: number;
  min?: number;
  label?: string;
  showValue?: boolean;
  size?: "sm" | "md" | "lg";
  variant?: "default" | "success" | "warning" | "error";
  className?: string;
  "aria-label"?: string;
  "aria-valuetext"?: string;
}

export function Progress({
  value,
  max = 100,
  min = 0,
  label,
  showValue = false,
  size = "md",
  variant = "default",
  className = "",
  "aria-label": ariaLabel,
  "aria-valuetext": ariaValueText,
}: ProgressProps) {
  const clampedValue = Math.max(min, Math.min(max, value));
  const percentage = ((clampedValue - min) / (max - min)) * 100;

  const sizeClasses = {
    sm: styles.sizeSm,
    md: styles.sizeMd,
    lg: styles.sizeLg,
  };

  const variantClasses = {
    default: styles.variantDefault,
    success: styles.variantSuccess,
    warning: styles.variantWarning,
    error: styles.variantError,
  };

  return (
    <div className={`${styles.progress} ${sizeClasses[size]} ${variantClasses[variant]} ${className}`} role="progressbar" aria-valuenow={clampedValue} aria-valuemin={min} aria-valuemax={max} aria-label={ariaLabel} aria-valuetext={ariaValueText}>
      {label && <div className={styles.label}>{label}</div>}
      <div className={styles.track}>
        <div
          className={styles.fill}
          style={{ width: `${percentage}%`, transition: "width 300ms ease-out" }}
        />
      </div>
      {showValue && (
        <div className={styles.value} aria-hidden="true">
          {Math.round(percentage)}%
        </div>
      )}
    </div>
  );
}

interface CircularProgressProps {
  value: number;
  max?: number;
  min?: number;
  size?: number;
  strokeWidth?: number;
  label?: string;
  showValue?: boolean;
  variant?: "default" | "success" | "warning" | "error";
  className?: string;
  "aria-label"?: string;
}

export function CircularProgress({
  value,
  max = 100,
  min = 0,
  size = 48,
  strokeWidth = 4,
  label,
  showValue = false,
  variant = "default",
  className = "",
  "aria-label": ariaLabel,
}: CircularProgressProps) {
  const clampedValue = Math.max(min, Math.min(max, value));
  const percentage = ((clampedValue - min) / (max - min)) * 100;
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const strokeDashoffset = circumference * (1 - percentage / 100);

  const variantClasses = {
    default: styles.circularDefault,
    success: styles.circularSuccess,
    warning: styles.circularWarning,
    error: styles.circularError,
  };

  return (
    <div className={`${styles.circularProgress} ${className}`} role="progressbar" aria-valuenow={clampedValue} aria-valuemin={min} aria-valuemax={max} aria-label={ariaLabel} style={{ width: size, height: size }}>
      <svg className={styles.circularSvg}>
        <circle
          className={`${styles.circularTrack} ${variantClasses[variant]}`}
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          strokeWidth={strokeWidth}
        />
        <circle
          className={styles.circularFill}
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          strokeWidth={strokeWidth}
          strokeDasharray={circumference}
          strokeDashoffset={strokeDashoffset}
          strokeLinecap="round"
          style={{
            transform: "rotate(-90deg)",
            transformOrigin: "center",
            transition: "stroke-dashoffset 300ms ease-out",
          }}
        />
      </svg>
      {(label || showValue) && (
        <div className={styles.circularLabel} style={{ width: size }}>
          {label && <span className={styles.circularLabelText}>{label}</span>}
          {showValue && <span className={styles.circularValue} aria-hidden="true">{Math.round(percentage)}%</span>}
        </div>
      )}
    </div>
  );
}