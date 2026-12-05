"use client";

import { useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Sparkles,
  X,
  Send,
  TrendingUp,
  AlertTriangle,
  Package,
  ArrowRight,
  ShieldAlert,
  Bot,
  User,
} from "lucide-react";
import { useApp } from "@/components/app-context";
import { Button, cn } from "@/components/ui";
import { apiFetch, uid } from "@/lib/client";

interface Message {
  id: string;
  sender: "user" | "esthy";
  text: string;
  timestamp: string;
}

export function FloatingAIAssistant() {
  const { user, business, role, can } = useApp();
  const pathname = usePathname();
  const [isOpen, setIsOpen] = useState(false);
  const [input, setInput] = useState("");
  const [messages, setMessages] = useState<Message[]>([
    {
      id: "init",
      sender: "esthy",
      text: `Hello ${user.fullName.split(" ")[0]}! I'm your Esthy-POS Intelligence Assistant for ${business.name}. How can I help you optimize your retail operations today?`,
      timestamp: "Just now",
    },
  ]);

  const quickPrompts = [
    { label: "Today's sales overview", query: "Summarize our sales and transactions today" },
    { label: "Items running low", query: "Which products are running low in stock?" },
    { label: "Top-selling products", query: "What are our best-performing products this week?" },
  ];

  async function handleSend(textToSend?: string) {
    const q = (textToSend || input).trim();
    if (!q) return;

    const userMsg: Message = {
      id: "u_" + uid(),
      sender: "user",
      text: q,
      timestamp: "Just now",
    };

    setMessages((prev) => [...prev, userMsg]);
    if (!textToSend) setInput("");

    if (!can("ai.view")) {
      setMessages((prev) => [
        ...prev,
        {
          id: "b_" + uid(),
          sender: "esthy",
          text: "Business intelligence insights are restricted to managers and owners.",
          timestamp: "Just now",
        },
      ]);
      return;
    }

    try {
      const history = messages.slice(-10).map((m) => ({ sender: m.sender, text: m.text }));
      const res = await apiFetch<{ answer: string }>("/api/intelligence", {
        method: "POST",
        body: { question: q, history },
      });
      setMessages((prev) => [
        ...prev,
        { id: "b_" + uid(), sender: "esthy", text: res.answer, timestamp: "Just now" },
      ]);
    } catch (e) {
      setMessages((prev) => [
        ...prev,
        {
          id: "b_" + uid(),
          sender: "esthy",
          text: (e as Error).message || "Unable to query intelligence right now.",
          timestamp: "Just now",
        },
      ]);
    }
  }

  return (
    <>
      {/* Floating Trigger Button */}
      <button
        type="button"
        onClick={() => setIsOpen(true)}
        aria-label="Open Esthy Intelligence Assistant"
        className={cn(
          "fixed bottom-20 right-5 z-40 flex h-13 w-13 items-center justify-center rounded-2xl bg-gradient-to-tr from-indigo-700 via-blue-600 to-emerald-500 text-white shadow-xl shadow-blue-900/30 ring-2 ring-white/30 transition-all hover:scale-105 hover:shadow-2xl active:scale-95 sm:bottom-6 sm:right-6",
          isOpen && "scale-0 opacity-0 pointer-events-none"
        )}
      >
        <Sparkles className="h-6 w-6 animate-pulse" />
        <span className="sr-only">Ask Esthy</span>
      </button>

      {/* Slide-over Assistant Drawer */}
      {isOpen && (
        <div className="fixed inset-0 z-50 overflow-hidden" role="dialog" aria-modal="true" aria-label="Esthy Assistant">
          <div
            className="absolute inset-0 bg-navy-950/40 backdrop-blur-xs transition-opacity"
            onClick={() => setIsOpen(false)}
          />

          <div className="fixed inset-y-0 right-0 flex max-w-full pl-10">
            <div className="w-screen max-w-md transform bg-white shadow-2xl transition-all flex flex-col">
              {/* Header */}
              <div className="flex items-center justify-between border-b border-[#e8edf5] bg-[radial-gradient(ellipse_at_14%_45%,#16366d_0%,#111d41_50%,#0b1430_100%)] px-5 py-4 text-white">
                <div className="flex items-center gap-2.5">
                  <div className="flex h-9 w-9 items-center justify-center rounded-[10px] bg-[linear-gradient(105deg,#174fe1,#137be8)] text-white shadow-sm ring-1 ring-[#45d8ea]/30">
                    <Sparkles className="h-5 w-5 text-[#38d1df]" />
                  </div>
                  <div>
                    <h2 className="text-sm font-bold tracking-tight">Esthy Intelligence</h2>
                    <p className="text-[11px] text-[#aab7d2]">Intelligent Retail System</p>
                  </div>
                </div>
                <div className="flex items-center gap-1">
                  <Link
                    href="/intelligence"
                    onClick={() => setIsOpen(false)}
                    className="rounded-[9px] bg-white/10 px-2.5 py-1 text-xs font-semibold text-[#e2eaf8] hover:bg-white/20 transition-colors"
                  >
                    Full Workspace
                  </Link>
                  <button
                    type="button"
                    onClick={() => setIsOpen(false)}
                    aria-label="Close assistant"
                    className="rounded-lg p-1.5 text-[#aab7d2] hover:bg-white/10 hover:text-white"
                  >
                    <X className="h-5 w-5" />
                  </button>
                </div>
              </div>

              {/* Context indicator */}
              <div className="border-b border-[#e8edf5] bg-[#f8faff] px-4 py-2 text-[11px] font-medium text-[#64748b] flex items-center justify-between">
                <span>Context: <strong className="text-[#0f172a] capitalize">{pathname.replace("/", "") || "dashboard"}</strong></span>
                <span className="flex items-center gap-1.5 text-[#53617a]">
                  <span className="h-1.5 w-1.5 rounded-full bg-[#24be9a] shadow-[0_0_0_3px_rgba(36,190,154,0.14)]" />
                  Verified Database Mode
                </span>
              </div>

              {/* Chat Message Stream */}
              <div className="flex-1 overflow-y-auto p-4 space-y-3.5">
                {messages.map((m) => (
                  <div
                    key={m.id}
                    className={cn(
                      "flex gap-2.5 max-w-[88%]",
                      m.sender === "user" ? "ml-auto flex-row-reverse" : "mr-auto"
                    )}
                  >
                    <div
                      className={cn(
                        "flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-xs font-bold",
                        m.sender === "user"
                          ? "bg-navy-900 text-white"
                          : "bg-indigo-100 text-indigo-700"
                      )}
                    >
                      {m.sender === "user" ? <User className="h-4 w-4" /> : <Bot className="h-4 w-4" />}
                    </div>
                    <div
                      className={cn(
                        "rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed shadow-xs",
                        m.sender === "user"
                          ? "bg-navy-900 text-white rounded-tr-none"
                          : "bg-slate-100 text-slate-800 rounded-tl-none border border-slate-200/60"
                      )}
                    >
                      <p>{m.text}</p>
                      <span
                        className={cn(
                          "mt-1 block text-[10px]",
                          m.sender === "user" ? "text-slate-300" : "text-slate-400"
                        )}
                      >
                        {m.timestamp}
                      </span>
                    </div>
                  </div>
                ))}
              </div>

              {/* Quick Prompts */}
              <div className="border-t border-slate-100 bg-slate-50/80 p-3">
                <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 mb-2">Suggested queries</p>
                <div className="flex flex-wrap gap-1.5">
                  {quickPrompts.map((p) => (
                    <button
                      key={p.label}
                      type="button"
                      onClick={() => handleSend(p.query)}
                      className="rounded-full border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-900 transition-colors"
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Chat Input */}
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  handleSend();
                }}
                className="border-t border-slate-200 bg-white p-3 flex items-end gap-2"
              >
                <textarea
                  rows={2}
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      handleSend();
                    }
                  }}
                  placeholder="Ask Esthy anything (long prompts supported; Shift+Enter for newline)..."
                  className="flex-1 resize-none rounded-xl border border-slate-300 px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-indigo-600 focus:outline-none focus:ring-1 focus:ring-indigo-600"
                />
                <Button type="submit" variant="primary" size="sm" className="rounded-xl px-3 h-10" disabled={!input.trim()}>
                  <Send className="h-3.5 w-3.5" />
                </Button>
              </form>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
