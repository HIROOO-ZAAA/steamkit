"use client";

import React, { forwardRef } from "react";
import styles from "./Radio.module.css";

interface RadioProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, "type"> {
  label?: string;
  description?: string;
  error?: string;
}

export const Radio = forwardRef<HTMLInputElement, RadioProps>(
  ({ label, description, error, className = "", id, disabled, required, ...props }, ref) => {
    const generatedId = React.useId();
    const radioId = id || generatedId;

    return (
      <div className={`${styles.radioWrapper} ${className}`}>
        <label htmlFor={radioId} className={styles.label}>
          <input
            ref={ref}
            id={radioId}
            type="radio"
            className={`${styles.input} ${error ? styles.error : ""}`}
            disabled={disabled}
            required={required}
            aria-describedby={error ? `${radioId}-error` : description ? `${radioId}-description` : undefined}
            {...props}
          />
          <span className={styles.indicator} />
          {label && <span className={styles.labelText}>{label}</span>}
        </label>
        {description && !error && (
          <p id={`${radioId}-description`} className={styles.description}>
            {description}
          </p>
        )}
        {error && (
          <p id={`${radioId}-error`} className={styles.errorMessage} role="alert">
            {error}
          </p>
        )}
      </div>
    );
  }
);

Radio.displayName = "Radio";

export interface RadioGroupOption {
  value: string;
  label: string;
  description?: string;
  disabled?: boolean;
}

interface RadioGroupProps {
  label?: string;
  description?: string;
  error?: string;
  options: RadioGroupOption[];
  value: string;
  onChange: (value: string) => void;
  name?: string;
  className?: string;
  disabled?: boolean;
  required?: boolean;
}

export function RadioGroup({
  label,
  description,
  error,
  options,
  value,
  onChange,
  name,
  className = "",
  disabled,
  required,
}: RadioGroupProps) {
  const groupId = React.useId();

  return (
    <fieldset className={`${styles.group} ${className}`} disabled={disabled}>
      {label && <legend className={styles.groupLabel}>{label}</legend>}
      {description && !error && <p className={styles.groupDescription}>{description}</p>}
      <div className={styles.options} role="radiogroup" aria-labelledby={label ? undefined : groupId}>
        {options.map((option) => (
          <div key={option.value} className={styles.option}>
            <Radio
              id={`${groupId}-${option.value}`}
              name={name}
              value={option.value}
              checked={value === option.value}
              onChange={(e) => onChange(e.target.value)}
              label={option.label}
              description={option.description}
              disabled={disabled || option.disabled}
              required={required}
            />
          </div>
        ))}
      </div>
      {error && <p className={styles.errorMessage} role="alert">{error}</p>}
    </fieldset>
  );
}