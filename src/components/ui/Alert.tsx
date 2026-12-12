"use client";

import React from "react";

export interface AlertProps {
  children: React.ReactNode;
  variant?: "default" | "success" | "warning" | "error" | "info";
  className?: string;
  role?: "alert" | "status";
  title?: string;
  description?: string;
}

export interface AlertTitleProps {
  children: React.ReactNode;
  className?: string;
}

export interface AlertDescriptionProps {
  children: React.ReactNode;
  className?: string;
}

const variantStyles = {
  default: {
    borderColor: "var(--border-default)",
    bg: "var(--bg-surface)",
    color: "var(--text-primary)",
  },
  success: {
    borderColor: "var(--color-primary)",
    bg: "rgba(var(--color-primary-rgb), 0.1)",
    color: "var(--color-primary)",
  },
  warning: {
    borderColor: "rgba(245, 158, 11, 0.3)",
    bg: "rgba(245, 158, 11, 0.1)",
    color: "var(--color-primary)",
  },
  error: {
    borderColor: "rgba(239, 68, 68, 0.3)",
    bg: "rgba(239, 68, 68, 0.1)",
    color: "var(--color-primary)",
  },
  info: {
    borderColor: "rgba(14, 165, 233, 0.3)",
    bg: "rgba(14, 165, 233, 0.1)",
    color: "var(--color-primary)",
  },
};

const baseContainerStyle: React.CSSProperties = {
  border: "1px solid var(--border-default)",
  background: "var(--bg-surface)",
  color: "var(--text-primary)",
  borderRadius: "var(--radius-md)",
  padding: "12px 16px",
  display: "flex",
  flexDirection: "column",
  gap: "8px",
  fontSize: "0.875rem",
  lineHeight: "1.5",
};

const titleStyle: React.CSSProperties = {
  fontFamily: "var(--font-heading)",
  fontWeight: "700",
  fontSize: "0.875rem",
  textTransform: "uppercase",
  letterSpacing: "0.04em",
  marginBottom: "4px",
};

const descriptionStyle: React.CSSProperties = {
  fontSize: "0.8125rem",
  lineHeight: "1.5",
  color: "var(--text-secondary)",
};

const childrenStyle: React.CSSProperties = {
  lineHeight: "1.5",
};

const alertTitleStyle: React.CSSProperties = {
  fontFamily: "var(--font-heading)",
  fontWeight: "700",
  fontSize: "0.875rem",
  textTransform: "uppercase",
  letterSpacing: "0.04em",
  marginBottom: "4px",
  color: "var(--text-primary)",
};

const alertDescriptionStyle: React.CSSProperties = {
  fontSize: "0.8125rem",
  lineHeight: "1.5",
  color: "var(--text-secondary)",
};

export const Alert: React.FC<AlertProps> = ({
  children,
  variant = "default",
  className = "",
  role = "alert",
  title,
  description,
}) => {
  const styles = variantStyles[variant] || variantStyles.default;

  const containerStyle: React.CSSProperties = {
    ...baseContainerStyle,
    borderColor: styles.borderColor,
    background: styles.bg,
    color: styles.color,
  };

  const titleStyleWithColor: React.CSSProperties = {
    ...titleStyle,
    color: styles.color,
  };

  return (
    <div
      style={containerStyle}
      role={role}
      aria-live={role === "alert" ? "assertive" : "polite"}
    >
      {(title || description) ? (
        <>
          {title && (
            <div style={titleStyleWithColor}>
              {title}
            </div>
          )}
          {description && (
            <div style={descriptionStyle}>
              {description}
            </div>
          )}
          <div style={childrenStyle}>
            {children}
          </div>
        </>
      ) : (
        children
      )}
    </div>
  );
};

export const AlertTitle: React.FC<AlertTitleProps> = ({ children, className = "" }) => (
  <h4 style={alertTitleStyle}>
    {children}
  </h4>
);

export const AlertDescription: React.FC<AlertDescriptionProps> = ({ children, className = "" }) => (
  <p style={alertDescriptionStyle}>
    {children}
  </p>
);
