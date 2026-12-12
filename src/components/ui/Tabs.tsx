"use client";

import React, { useState, useRef, useId } from "react";
import styles from "./Tabs.module.css";

interface TabItem {
  value: string;
  label: string;
  disabled?: boolean;
  icon?: React.ReactNode;
}

interface TabsProps {
  tabs: TabItem[];
  value: string;
  onChange: (value: string) => void;
  className?: string;
  variant?: "line" | "enclosed" | "soft";
  orientation?: "horizontal" | "vertical";
}

export function Tabs({
  tabs,
  value,
  onChange,
  className = "",
  variant = "line",
  orientation = "horizontal",
}: TabsProps) {
  const tabsRef = useRef<HTMLDivElement>(null);
  const [focusedIndex, setFocusedIndex] = useState(
    tabs.findIndex((t) => t.value === value)
  );
  const id = useId();

  const handleKeyDown = (e: React.KeyboardEvent) => {
    const enabledTabs = tabs.filter((t) => !t.disabled);
    if (enabledTabs.length === 0) return;

    let newIndex = focusedIndex;

    if (orientation === "horizontal") {
      switch (e.key) {
        case "ArrowRight":
          e.preventDefault();
          newIndex = (focusedIndex + 1) % enabledTabs.length;
          break;
        case "ArrowLeft":
          e.preventDefault();
          newIndex = (focusedIndex - 1 + enabledTabs.length) % enabledTabs.length;
          break;
        case "Home":
          e.preventDefault();
          newIndex = 0;
          break;
        case "End":
          e.preventDefault();
          newIndex = enabledTabs.length - 1;
          break;
      }
    } else {
      switch (e.key) {
        case "ArrowDown":
          e.preventDefault();
          newIndex = (focusedIndex + 1) % enabledTabs.length;
          break;
        case "ArrowUp":
          e.preventDefault();
          newIndex = (focusedIndex - 1 + enabledTabs.length) % enabledTabs.length;
          break;
        case "Home":
          e.preventDefault();
          newIndex = 0;
          break;
        case "End":
          e.preventDefault();
          newIndex = enabledTabs.length - 1;
          break;
      }
    }

    if (newIndex !== focusedIndex) {
      const tab = enabledTabs[newIndex];
      if (!tab.disabled) {
        setFocusedIndex(newIndex);
      }
    }

    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      const tab = enabledTabs[focusedIndex];
      if (!tab.disabled) {
        onChange(tab.value);
      }
    }
  };

  const handleTabClick = (tabValue: string, disabled?: boolean) => {
    if (!disabled) {
      onChange(tabValue);
    }
  };

  const variantClasses = {
    line: styles.variantLine,
    enclosed: styles.variantEnclosed,
    soft: styles.variantSoft,
  };

  const orientationClasses = {
    horizontal: styles.horizontal,
    vertical: styles.vertical,
  };

  return (
    <div
      ref={tabsRef}
      className={`${styles.tabs} ${variantClasses[variant]} ${orientationClasses[orientation]} ${className}`}
      role="tablist"
      aria-orientation={orientation}
      onKeyDown={handleKeyDown}
    >
      {tabs.map((tab, index) => {
        const isSelected = tab.value === value;
        const isFocused = index === focusedIndex;
        const tabId = `${id}-tab-${tab.value}`;
        const panelId = `${id}-panel-${tab.value}`;

        return (
          <button
            key={tab.value}
            type="button"
            role="tab"
            id={tabId}
            aria-selected={isSelected}
            aria-controls={panelId}
            tabIndex={isSelected || isFocused ? 0 : -1}
            disabled={tab.disabled}
            className={`${styles.tab} ${isSelected ? styles.selected : ""} ${isFocused ? styles.focused : ""} ${tab.disabled ? styles.disabled : ""}`}
            onClick={() => handleTabClick(tab.value, tab.disabled)}
            onFocus={() => setFocusedIndex(index)}
          >
            {tab.icon && <span className={styles.tabIcon} aria-hidden="true">{tab.icon}</span>}
            <span className={styles.tabLabel}>{tab.label}</span>
          </button>
        );
      })}
    </div>
  );
}

interface TabPanelProps {
  value: string;
  activeValue: string;
  children: React.ReactNode;
  className?: string;
}

export function TabPanel({ value, activeValue, children, className = "" }: TabPanelProps) {
  if (value !== activeValue) return null;

  return (
    <div
      role="tabpanel"
      className={`${styles.tabPanel} ${className}`}
      tabIndex={0}
    >
      {children}
    </div>
  );
}

// Re-exports for convenience
export { Tabs as TabList };
export { Tabs as TabTrigger };
export { TabPanel as TabContent };