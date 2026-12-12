"use client";

import React, { forwardRef } from "react";
import styles from "./Switch.module.css";

interface SwitchProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, "type"> {
  label?: string;
  description?: string;
  error?: string;
}

export const Switch = forwardRef<HTMLInputElement, SwitchProps>(
  ({ label, description, error, className = "", id, disabled, required, ...props }, ref) => {
    const generatedId = React.useId();
    const switchId = id || generatedId;

    return (
      <div className={`${styles.switchWrapper} ${className}`}>
        <label htmlFor={switchId} className={styles.label}>
          <input
            ref={ref}
            id={switchId}
            type="checkbox"
            role="switch"
            className={`${styles.input} ${error ? styles.error : ""}`}
            disabled={disabled}
            required={required}
            aria-invalid={!!error}
            aria-describedby={error ? `${switchId}-error` : description ? `${switchId}-description` : undefined}
            {...props}
          />
          <span className={styles.track}>
            <span className={styles.thumb} />
          </span>
          {label && <span className={styles.labelText}>{label}</span>}
        </label>
        {description && !error && (
          <p id={`${switchId}-description`} className={styles.description}>
            {description}
          </p>
        )}
        {error && (
          <p id={`${switchId}-error`} className={styles.errorMessage} role="alert">
            {error}
          </p>
        )}
      </div>
    );
  }
);

Switch.displayName = "Switch";