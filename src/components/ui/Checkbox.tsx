"use client";

import React, { forwardRef } from "react";
import { Check } from "lucide-react";
import styles from "./Checkbox.module.css";

interface CheckboxProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, "type"> {
  label?: string;
  description?: string;
  error?: string;
}

export const Checkbox = forwardRef<HTMLInputElement, CheckboxProps>(
  ({ label, description, error, className = "", id, disabled, required, ...props }, ref) => {
    const generatedId = React.useId();
    const checkboxId = id || generatedId;

    return (
      <div className={`${styles.checkboxWrapper} ${className}`}>
        <label htmlFor={checkboxId} className={styles.label}>
          <input
            ref={ref}
            id={checkboxId}
            type="checkbox"
            className={`${styles.input} ${error ? styles.error : ""}`}
            disabled={disabled}
            required={required}
            aria-invalid={!!error}
            aria-describedby={error ? `${checkboxId}-error` : description ? `${checkboxId}-description` : undefined}
            {...props}
          />
          <span className={styles.indicator}>
            <Check size={14} aria-hidden="true" />
          </span>
          {label && <span className={styles.labelText}>{label}</span>}
        </label>
        {description && !error && (
          <p id={`${checkboxId}-description`} className={styles.description}>
            {description}
          </p>
        )}
        {error && (
          <p id={`${checkboxId}-error`} className={styles.errorMessage} role="alert">
            {error}
          </p>
        )}
      </div>
    );
  }
);

Checkbox.displayName = "Checkbox";

export interface CheckboxGroupOption {
  value: string;
  label: string;
  description?: string;
  disabled?: boolean;
}

interface CheckboxGroupProps {
  label?: string;
  description?: string;
  error?: string;
  options: CheckboxGroupOption[];
  value: string[];
  onChange: (value: string[]) => void;
  name?: string;
  className?: string;
  disabled?: boolean;
  required?: boolean;
}

export function CheckboxGroup({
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
}: CheckboxGroupProps) {
  const groupId = React.useId();

  const handleChange = (optionValue: string, checked: boolean) => {
    const newValue = checked
      ? [...value, optionValue]
      : value.filter((v) => v !== optionValue);
    onChange(newValue);
  };

  return (
    <fieldset className={`${styles.group} ${className}`} disabled={disabled}>
      {label && <legend className={styles.groupLabel}>{label}</legend>}
      {description && !error && <p className={styles.groupDescription}>{description}</p>}
      <div className={styles.options} role="group" aria-labelledby={label ? undefined : groupId}>
        {options.map((option) => (
          <div key={option.value} className={styles.option}>
            <Checkbox
              id={`${groupId}-${option.value}`}
              name={name}
              checked={value.includes(option.value)}
              onChange={(e) => handleChange(option.value, e.target.checked)}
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