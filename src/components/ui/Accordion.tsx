"use client";

import React, { useState, useRef, useId, useEffect } from "react";
import { ChevronDown } from "lucide-react";
import styles from "./Accordion.module.css";

interface AccordionItem {
  value: string;
  trigger: React.ReactNode;
  content: React.ReactNode;
  disabled?: boolean;
}

interface AccordionProps {
  items: AccordionItem[];
  value: string | string[];
  onChange: (value: string | string[]) => void;
  className?: string;
  type?: "single" | "multiple";
  collapsible?: boolean;
}

export function Accordion({
  items,
  value,
  onChange,
  className = "",
  type = "single",
  collapsible = true,
}: AccordionProps) {
  const isMultiple = type === "multiple";
  const values = isMultiple ? (value as string[]) : [value as string];

  const handleToggle = (itemValue: string) => {
    if (isMultiple) {
      const newValues = values.includes(itemValue)
        ? values.filter((v) => v !== itemValue)
        : [...values, itemValue];
      onChange(newValues);
    } else {
      if (values[0] === itemValue && collapsible) {
        onChange("");
      } else {
        onChange(itemValue);
      }
    }
  };

  return (
    <div className={`${styles.accordion} ${className}`}>
      {items.map((item) => (
        <AccordionItemComponent
          key={item.value}
          item={item}
          isOpen={values.includes(item.value)}
          onToggle={handleToggle}
          disabled={item.disabled}
        />
      ))}
    </div>
  );
}

interface AccordionItemComponentProps {
  item: AccordionItem;
  isOpen: boolean;
  onToggle: (value: string) => void;
  disabled?: boolean;
}

function AccordionItemComponent({
  item,
  isOpen,
  onToggle,
  disabled,
}: AccordionItemComponentProps) {
  const contentRef = useRef<HTMLDivElement>(null);
  const triggerId = useId();
  const contentId = useId();
  const [height, setHeight] = useState(0);

  useEffect(() => {
    if (contentRef.current) {
      setHeight(isOpen ? contentRef.current.scrollHeight : 0);
    }
  }, [isOpen]);

  return (
    <details
      className={`${styles.item} ${isOpen ? styles.open : ""} ${disabled ? styles.disabled : ""}`}
      open={isOpen}
      onToggle={(e) => {
        if (!disabled) {
          e.preventDefault();
          onToggle(item.value);
        }
      }}
    >
      <summary
        id={triggerId}
        aria-controls={contentId}
        aria-expanded={isOpen}
        className={styles.trigger}
        onClick={(e) => {
          if (disabled) e.preventDefault();
        }}
      >
        <span className={styles.triggerContent}>{item.trigger}</span>
        <ChevronDown
          size={18}
          className={`${styles.chevron} ${isOpen ? styles.rotated : ""}`}
          aria-hidden="true"
        />
      </summary>
      <div
        id={contentId}
        ref={contentRef}
        role="region"
        aria-labelledby={triggerId}
        className={styles.content}
        style={{ maxHeight: height }}
      >
        <div className={styles.contentInner}>{item.content}</div>
      </div>
    </details>
  );
}

// Re-exports for convenience
export { Accordion as AccordionItem };
export { AccordionItemComponent as AccordionTrigger };
export { AccordionItemComponent as AccordionContent };