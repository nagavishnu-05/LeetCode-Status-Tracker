import { useState, useRef, useEffect } from "react";
import { motion as Motion, AnimatePresence } from "framer-motion";
import { ChevronDown, Check } from "lucide-react";

/**
 * Reusable styled dropdown component replacing native <select> popups.
 *
 * Props:
 * - value: string | number
 * - onChange: (value: string) => void
 * - options: Array<{ value: string | number, label: string }>
 * - placeholder?: string
 * - disabled?: boolean
 * - accent?: "blue" | "purple"
 * - ariaLabel?: string
 * - className?: string
 */
export default function CustomSelect({
  value,
  onChange,
  options = [],
  placeholder = "Select an option",
  disabled = false,
  accent = "blue",
  ariaLabel,
  className = "",
}) {
  const [open, setOpen] = useState(false);
  const [highlightedIndex, setHighlightedIndex] = useState(-1);
  const containerRef = useRef(null);

  const selectedOption = options.find((opt) => String(opt.value) === String(value));
  const displayLabel = selectedOption ? selectedOption.label : placeholder;

  const focusClasses =
    accent === "purple"
      ? open
        ? "border-purple-500 bg-white ring-2 ring-purple-500/15"
        : "border-gray-200 hover:border-gray-300 bg-gray-50/70 focus-visible:border-purple-500 focus-visible:bg-white focus-visible:ring-2 focus-visible:ring-purple-500/15"
      : open
      ? "border-blue-500 bg-white ring-2 ring-blue-500/15"
      : "border-gray-200 hover:border-gray-300 bg-gray-50/70 focus-visible:border-blue-500 focus-visible:bg-white focus-visible:ring-2 focus-visible:ring-blue-500/15";

  const activeItemClasses =
    accent === "purple"
      ? "bg-purple-50 text-purple-700"
      : "bg-blue-50 text-blue-700";

  const checkColor = accent === "purple" ? "text-purple-600" : "text-blue-600";

  useEffect(() => {
    const handleClickOutside = (e) => {
      if (containerRef.current && !containerRef.current.contains(e.target)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  useEffect(() => {
    if (disabled && open) {
      setOpen(false);
    }
  }, [disabled, open]);

  useEffect(() => {
    if (open) {
      const idx = options.findIndex((opt) => String(opt.value) === String(value));
      setHighlightedIndex(idx >= 0 ? idx : 0);
    }
  }, [open, options, value]);

  const handleSelect = (optValue) => {
    onChange(String(optValue));
    setOpen(false);
  };

  const handleKeyDown = (e) => {
    if (disabled) return;
    if (e.key === "Escape") {
      setOpen(false);
      return;
    }
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      if (!open) {
        setOpen(true);
      } else if (highlightedIndex >= 0 && options[highlightedIndex]) {
        handleSelect(options[highlightedIndex].value);
      }
      return;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (!open) {
        setOpen(true);
      } else {
        setHighlightedIndex((prev) => (prev + 1 < options.length ? prev + 1 : 0));
      }
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      if (!open) {
        setOpen(true);
      } else {
        setHighlightedIndex((prev) => (prev - 1 >= 0 ? prev - 1 : options.length - 1));
      }
    }
  };

  return (
    <div ref={containerRef} className={`relative w-full ${className}`}>
      <button
        type="button"
        role="combobox"
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-label={ariaLabel || placeholder}
        disabled={disabled}
        onClick={() => !disabled && setOpen((prev) => !prev)}
        onKeyDown={handleKeyDown}
        className={`w-full flex items-center justify-between gap-2 rounded-xl border px-4 py-3 text-sm font-medium shadow-xs focus:outline-none transition-all duration-200 cursor-pointer disabled:bg-gray-100 disabled:text-gray-400 disabled:border-gray-200 disabled:shadow-none disabled:cursor-not-allowed ${
          disabled ? "border-gray-200 bg-gray-100 text-gray-400" : focusClasses
        }`}
      >
        <span className={`truncate ${selectedOption ? "text-gray-900" : "text-gray-500"}`}>
          {displayLabel}
        </span>
        <ChevronDown
          size={17}
          className={`shrink-0 text-gray-400 transition-transform duration-200 ${
            open ? "rotate-180 text-gray-600" : ""
          }`}
        />
      </button>

      <AnimatePresence>
        {open && (
          <Motion.ul
            role="listbox"
            initial={{ opacity: 0, y: -6, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -4, scale: 0.98 }}
            transition={{ duration: 0.15, ease: "easeOut" }}
            className="absolute left-0 right-0 z-[70] mt-2 max-h-64 min-w-[160px] overflow-y-auto rounded-xl bg-white border border-gray-100 p-1.5 shadow-xl shadow-gray-300/60 focus:outline-none"
          >
            {options.length === 0 ? (
              <li className="px-3.5 py-2.5 text-sm text-gray-400 text-center">
                No options available
              </li>
            ) : (
              options.map((opt, idx) => {
                const isSelected = String(opt.value) === String(value);
                const isHighlighted = idx === highlightedIndex;
                return (
                  <li
                    key={opt.value}
                    role="option"
                    aria-selected={isSelected}
                    onMouseEnter={() => setHighlightedIndex(idx)}
                    onClick={() => handleSelect(opt.value)}
                    className={`flex items-center justify-between gap-2 rounded-lg px-3.5 py-2.5 text-sm font-medium cursor-pointer transition-colors duration-150 ${
                      isSelected
                        ? `${activeItemClasses} font-semibold`
                        : isHighlighted
                        ? "bg-gray-100/90 text-gray-900"
                        : "text-gray-700 hover:bg-gray-50"
                    }`}
                  >
                    <span className="truncate">{opt.label}</span>
                    {isSelected && <Check size={16} className={`shrink-0 ${checkColor}`} />}
                  </li>
                );
              })
            )}
          </Motion.ul>
        )}
      </AnimatePresence>
    </div>
  );
}
