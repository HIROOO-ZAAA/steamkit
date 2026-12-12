"use client";

import React from "react";
import styles from "./Separator.module.css";

interface SeparatorProps extends React.HTMLAttributes<HTMLDivElement> {
  orientation?: "horizontal" | "vertical";
  decorative?: boolean;
  className?: string;
}

export function Separator({
  orientation = "horizontal",
  decorative = true,
  className = "",
  ...props
}: SeparatorProps) {
  return (
    <div
      role={decorative ? "none" : "separator"}
      aria-orientation={decorative ? undefined : orientation}
      className={`${styles.separator} ${styles[orientation]} ${className}`}
      {...props}
    />
  );
}

interface SeparatorWithLabelProps extends Omit<SeparatorProps, "decorative"> {
  label: string;
  labelPosition?: "start" | "center" | "end";
}

export function SeparatorWithLabel({
  label,
  labelPosition = "center",
  orientation = "horizontal",
  className = "",
  ...props
}: SeparatorWithLabelProps) {
  if (orientation === "vertical") {
    return <Separator orientation="vertical" {...props} />;
  }

  return (
    <div className={`${styles.withLabel} ${className}`} {...props}>
      {labelPosition === "start" && (
        <>
          <span className={styles.label}>{label}</span>
          <Separator className={styles.flex1} />
        </>
      )}
      {labelPosition === "center" && (
        <>
          <Separator className={styles.flex1} />
          <span className={styles.label}>{label}</span>
          <Separator className={styles.flex1} />
        </>
      )}
      {labelPosition === "end" && (
        <>
          <Separator className={styles.flex1} />
          <span className={styles.label}>{label}</span>
        </>
      )}
    </div>
  );
}