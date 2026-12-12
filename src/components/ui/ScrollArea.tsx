"use client";

import React, { forwardRef, useRef, useEffect, useState } from "react";
import styles from "./ScrollArea.module.css";

interface ScrollAreaProps extends React.HTMLAttributes<HTMLDivElement> {
  type?: "auto" | "always" | "hover" | "scroll";
  className?: string;
}

export const ScrollArea = forwardRef<HTMLDivElement, ScrollAreaProps>(
  ({ type = "auto", className = "", children, style, ...props }, ref) => {
    const viewportRef = useRef<HTMLDivElement>(null);
    const contentRef = useRef<HTMLDivElement>(null);
    const scrollbarXRef = useRef<HTMLDivElement>(null);
    const scrollbarYRef = useRef<HTMLDivElement>(null);
    const thumbXRef = useRef<HTMLDivElement>(null);
    const thumbYRef = useRef<HTMLDivElement>(null);
    const [showX, setShowX] = useState(false);
    const [showY, setShowY] = useState(false);
    const [thumbXStyle, setThumbXStyle] = useState<React.CSSProperties>({});
    const [thumbYStyle, setThumbYStyle] = useState<React.CSSProperties>({});
    const isDraggingX = useRef(false);
    const isDraggingY = useRef(false);
    const dragStart = useRef({ x: 0, y: 0, scrollLeft: 0, scrollTop: 0 });

    const updateScrollbars = () => {
      const viewport = viewportRef.current;
      const content = contentRef.current;
      if (!viewport || !content) return;

      const { scrollWidth, scrollHeight, clientWidth, clientHeight, scrollLeft, scrollTop } = viewport;

      const showHorizontal = scrollWidth > clientWidth;
      const showVertical = scrollHeight > clientHeight;

      setShowX(showHorizontal);
      setShowY(showVertical);

      if (showHorizontal) {
        const thumbWidth = Math.max(32, (clientWidth / scrollWidth) * clientWidth);
        const maxScrollLeft = scrollWidth - clientWidth;
        const left = maxScrollLeft > 0 ? (scrollLeft / maxScrollLeft) * (clientWidth - thumbWidth) : 0;
        setThumbXStyle({ width: thumbWidth, transform: `translateX(${left}px)` });
      }

      if (showVertical) {
        const thumbHeight = Math.max(32, (clientHeight / scrollHeight) * clientHeight);
        const maxScrollTop = scrollHeight - clientHeight;
        const top = maxScrollTop > 0 ? (scrollTop / maxScrollTop) * (clientHeight - thumbHeight) : 0;
        setThumbYStyle({ height: thumbHeight, transform: `translateY(${top}px)` });
      }
    };

    useEffect(() => {
      const viewport = viewportRef.current;
      if (!viewport) return;

      updateScrollbars();
      viewport.addEventListener("scroll", updateScrollbars, { passive: true });

      const resizeObserver = new ResizeObserver(updateScrollbars);
      resizeObserver.observe(viewport);
      if (contentRef.current) resizeObserver.observe(contentRef.current);

      return () => {
        viewport.removeEventListener("scroll", updateScrollbars);
        resizeObserver.disconnect();
      };
    }, [type]);

    const handleViewportEnter = () => {
      if (type === "hover") {
        setShowX(true);
        setShowY(true);
      }
    };

    const handleViewportLeave = () => {
      if (type === "hover" && !isDraggingX.current && !isDraggingY.current) {
        setShowX(false);
        setShowY(false);
      }
    };

    const handleThumbMouseDown = (e: React.MouseEvent, axis: "x" | "y") => {
      e.preventDefault();
      e.stopPropagation();
      const viewport = viewportRef.current;
      if (!viewport) return;

      if (axis === "x") {
        isDraggingX.current = true;
        dragStart.current = {
          x: e.clientX,
          y: e.clientY,
          scrollLeft: viewport.scrollLeft,
          scrollTop: viewport.scrollTop,
        };
      } else {
        isDraggingY.current = true;
        dragStart.current = {
          x: e.clientX,
          y: e.clientY,
          scrollLeft: viewport.scrollLeft,
          scrollTop: viewport.scrollTop,
        };
      }

      document.addEventListener("mousemove", handleDocumentMouseMove);
      document.addEventListener("mouseup", handleDocumentMouseUp);
    };

    const handleDocumentMouseMove = (e: MouseEvent) => {
      const viewport = viewportRef.current;
      if (!viewport) return;

      if (isDraggingX.current) {
        const content = contentRef.current;
        const scrollbar = scrollbarXRef.current;
        if (!content || !scrollbar) return;

        const deltaX = e.clientX - dragStart.current.x;
        const scrollbarWidth = scrollbar.clientWidth;
        const thumb = thumbXRef.current;
        const thumbWidth = thumb?.clientWidth || 0;
        const maxThumbTravel = scrollbarWidth - thumbWidth;
        const contentWidth = content.scrollWidth;
        const viewportWidth = viewport.clientWidth;
        const maxScroll = contentWidth - viewportWidth;

        if (maxThumbTravel > 0 && maxScroll > 0) {
          const scrollLeft = dragStart.current.scrollLeft + (deltaX / maxThumbTravel) * maxScroll;
          viewport.scrollLeft = Math.max(0, Math.min(maxScroll, scrollLeft));
        }
      }

      if (isDraggingY.current) {
        const content = contentRef.current;
        const scrollbar = scrollbarYRef.current;
        if (!content || !scrollbar) return;

        const deltaY = e.clientY - dragStart.current.y;
        const scrollbarHeight = scrollbar.clientHeight;
        const thumb = thumbYRef.current;
        const thumbHeight = thumb?.clientHeight || 0;
        const maxThumbTravel = scrollbarHeight - thumbHeight;
        const contentHeight = content.scrollHeight;
        const viewportHeight = viewport.clientHeight;
        const maxScroll = contentHeight - viewportHeight;

        if (maxThumbTravel > 0 && maxScroll > 0) {
          const scrollTop = dragStart.current.scrollTop + (deltaY / maxThumbTravel) * maxScroll;
          viewport.scrollTop = Math.max(0, Math.min(maxScroll, scrollTop));
        }
      }
    };

    const handleDocumentMouseUp = () => {
      isDraggingX.current = false;
      isDraggingY.current = false;
      document.removeEventListener("mousemove", handleDocumentMouseMove);
      document.removeEventListener("mouseup", handleDocumentMouseUp);

      if (type === "hover") {
        setShowX(false);
        setShowY(false);
      }
    };

    const handleScrollbarClick = (e: React.MouseEvent, axis: "x" | "y") => {
      const viewport = viewportRef.current;
      const scrollbar = axis === "x" ? scrollbarXRef.current : scrollbarYRef.current;
      const thumb = axis === "x" ? thumbXRef.current : thumbYRef.current;
      if (!viewport || !scrollbar || !thumb) return;

      const rect = scrollbar.getBoundingClientRect();
      const thumbRect = thumb.getBoundingClientRect();
      const thumbSize = axis === "x" ? thumbRect.width : thumbRect.height;

      let clickPosition: number;
      if (axis === "x") {
        clickPosition = e.clientX - rect.left - thumbSize / 2;
      } else {
        clickPosition = e.clientY - rect.top - thumbSize / 2;
      }

      const maxThumbTravel = (axis === "x" ? scrollbar.clientWidth : scrollbar.clientHeight) - thumbSize;
      const contentSize = axis === "x" ? viewport.scrollWidth : viewport.scrollHeight;
      const viewportSize = axis === "x" ? viewport.clientWidth : viewport.clientHeight;
      const maxScroll = contentSize - viewportSize;

      if (maxThumbTravel > 0 && maxScroll > 0) {
        const newScroll = (clickPosition / maxThumbTravel) * maxScroll;
        if (axis === "x") {
          viewport.scrollLeft = Math.max(0, Math.min(maxScroll, newScroll));
        } else {
          viewport.scrollTop = Math.max(0, Math.min(maxScroll, newScroll));
        }
      }
    };

    const scrollbarXVisible = showX && (type === "always" || type === "scroll" || type === "hover");
    const scrollbarYVisible = showY && (type === "always" || type === "scroll" || type === "hover");

    return (
      <div
        ref={ref}
        className={`${styles.scrollArea} ${className}`}
        style={style}
        onMouseEnter={handleViewportEnter}
        onMouseLeave={handleViewportLeave}
        {...props}
      >
        <div
          ref={viewportRef}
          className={styles.viewport}
          tabIndex={0}
          onScroll={updateScrollbars}
        >
          <div ref={contentRef} className={styles.content}>
            {children}
          </div>
        </div>

        {scrollbarXVisible && (
          <div
            ref={scrollbarXRef}
            className={`${styles.scrollbar} ${styles.horizontal} ${showX ? styles.visible : styles.hidden}`}
            onMouseDown={(e) => handleScrollbarClick(e, "x")}
            onMouseEnter={() => setShowX(true)}
            onMouseLeave={() => {
              if (type === "hover" && !isDraggingX.current) setShowX(false);
            }}
            role="slider"
            aria-orientation="horizontal"
            aria-label="Horizontal scroll"
            aria-valuenow={showX ? Math.round((viewportRef.current?.scrollLeft || 0) / Math.max(1, (viewportRef.current?.scrollWidth || 1) - (viewportRef.current?.clientWidth || 1)) * 100) : 0}
            aria-valuemin={0}
            aria-valuemax={100}
          >
            <div
              ref={thumbXRef}
              className={`${styles.thumb} ${styles.horizontal}`}
              style={thumbXStyle}
              onMouseDown={(e) => handleThumbMouseDown(e, "x")}
            />
          </div>
        )}

        {scrollbarYVisible && (
          <div
            ref={scrollbarYRef}
            className={`${styles.scrollbar} ${styles.vertical} ${showY ? styles.visible : styles.hidden}`}
            onMouseDown={(e) => handleScrollbarClick(e, "y")}
            onMouseEnter={() => setShowY(true)}
            onMouseLeave={() => {
              if (type === "hover" && !isDraggingY.current) setShowY(false);
            }}
            role="slider"
            aria-orientation="vertical"
            aria-label="Vertical scroll"
            aria-valuenow={showY ? Math.round((viewportRef.current?.scrollTop || 0) / Math.max(1, (viewportRef.current?.scrollHeight || 1) - (viewportRef.current?.clientHeight || 1)) * 100) : 0}
            aria-valuemin={0}
            aria-valuemax={100}
          >
            <div
              ref={thumbYRef}
              className={`${styles.thumb} ${styles.vertical}`}
              style={thumbYStyle}
              onMouseDown={(e) => handleThumbMouseDown(e, "y")}
            />
          </div>
        )}

        <style jsx>{`
          .${styles.viewport} {
            overflow: hidden;
          }
        `}</style>
      </div>
    );
  }
);

ScrollArea.displayName = "ScrollArea";