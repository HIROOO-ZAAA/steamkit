"use client";

import React from "react";
import styles from "./Skeleton.module.css";

interface SkeletonProps {
  variant?: "text" | "circular" | "rectangular" | "card";
  width?: string | number;
  height?: string | number;
  className?: string;
  animation?: "pulse" | "wave" | "none";
}

export function Skeleton({
  variant = "text",
  width,
  height,
  className = "",
  animation = "pulse",
}: SkeletonProps) {
  const variantClasses = {
    text: styles.variantText,
    circular: styles.variantCircular,
    rectangular: styles.variantRectangular,
    card: styles.variantCard,
  };

  const animationClasses = {
    pulse: styles.animationPulse,
    wave: styles.animationWave,
    none: "",
  };

  const style: React.CSSProperties = {
    width,
    height,
  };

  return (
    <div
      className={`${styles.skeleton} ${variantClasses[variant]} ${animationClasses[animation]} ${className}`}
      style={style}
      aria-hidden="true"
    />
  );
}

interface SkeletonTextProps {
  lines?: number;
  width?: string | number;
  lineHeight?: number;
  className?: string;
  animation?: "pulse" | "wave" | "none";
}

export function SkeletonText({
  lines = 3,
  width = "100%",
  lineHeight = 1.5,
  className = "",
  animation = "pulse",
}: SkeletonTextProps) {
  const animationClasses = {
    pulse: styles.animationPulse,
    wave: styles.animationWave,
    none: "",
  };

  return (
    <div className={`${styles.skeletonText} ${className}`} style={{ width }}>
      {Array.from({ length: lines }).map((_, index) => (
        <div
          key={index}
          className={`${styles.skeletonLine} ${animationClasses[animation]}`}
          style={{
            height: "1em",
            lineHeight,
            marginBottom: index === lines - 1 ? 0 : "0.5em",
            width: index === lines - 1 ? "60%" : "100%",
          }}
          aria-hidden="true"
        />
      ))}
    </div>
  );
}

interface SkeletonCardProps {
  className?: string;
  animation?: "pulse" | "wave" | "none";
  showAvatar?: boolean;
  showAction?: boolean;
  lines?: number;
}

export function SkeletonCard({
  className = "",
  animation = "pulse",
  showAvatar = true,
  showAction = true,
  lines = 3,
}: SkeletonCardProps) {
  const animationClasses = {
    pulse: styles.animationPulse,
    wave: styles.animationWave,
    none: "",
  };

  return (
    <div className={`${styles.skeletonCard} ${animationClasses[animation]} ${className}`} aria-hidden="true">
      <div className={styles.cardHeader}>
        {showAvatar && <div className={`${styles.cardAvatar} ${animationClasses[animation]}`} />}
        <div className={styles.cardHeaderContent}>
          <div className={`${styles.cardTitle} ${animationClasses[animation]}`} />
          <div className={`${styles.cardSubtitle} ${animationClasses[animation]}`} />
        </div>
      </div>
      <div className={styles.cardBody}>
        <SkeletonText lines={lines} animation={animation} />
      </div>
      {showAction && (
        <div className={styles.cardFooter}>
          <div className={`${styles.cardAction} ${animationClasses[animation]}`} />
        </div>
      )}
    </div>
  );
}

interface SkeletonTableProps {
  rows?: number;
  columns?: number;
  className?: string;
  animation?: "pulse" | "wave" | "none";
}

export function SkeletonTable({
  rows = 5,
  columns = 4,
  className = "",
  animation = "pulse",
}: SkeletonTableProps) {
  const animationClasses = {
    pulse: styles.animationPulse,
    wave: styles.animationWave,
    none: "",
  };

  return (
    <div className={`${styles.skeletonTable} ${className}`} aria-hidden="true">
      <div className={`${styles.tableHeader} ${animationClasses[animation]}`}>
        {Array.from({ length: columns }).map((_, i) => (
          <div key={i} className={styles.tableCell} style={{ width: i === 0 ? "30%" : "auto" }} />
        ))}
      </div>
      {Array.from({ length: rows }).map((_, rowIndex) => (
        <div key={rowIndex} className={`${styles.tableRow} ${animationClasses[animation]}`}>
          {Array.from({ length: columns }).map((_, colIndex) => (
            <div key={colIndex} className={styles.tableCell} style={{ width: colIndex === 0 ? "30%" : "auto" }} />
          ))}
        </div>
      ))}
    </div>
  );
}