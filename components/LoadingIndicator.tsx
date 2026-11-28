import { useEffect, useState } from "react";

const WAITING_MESSAGES = [
  "Robots are doing the heavy lifting for you...",
  "Crunching your campaign numbers...",
  "Digging through your ad data...",
  "Teaching the robots marketing...",
  "Almost there...",
  "Counting clicks so you don't have to...",
  "Peeking at your ad performance...",
  "Running the numbers...",
  "Sorting through your campaigns...",
  "Making sense of the data...",
  "Giving your ads a closer look...",
  "Lining up your insights...",
  "Doing the math on your ad spend...",
  "Pulling your latest results...",
  "Comparing today vs. yesterday...",
  "Looking for wins in your campaigns...",
  "Tracking down your best-performing ad...",
  "Reviewing your targeting...",
  "Spotting trends in your spend...",
  "Putting the pieces together...",
  "Fetching your latest numbers...",
  "Reading between the lines of your data...",
  "Checking what's working and what's not...",
  "Sizing up your audience...",
  "Running a quick diagnostic...",
  "Scanning your ad sets...",
  "Double-checking the details...",
  "Weighing your options...",
  "Getting your answer ready...",
  "Wrapping up the analysis...",
];

const ROTATE_INTERVAL_MS = 2250;

/**
 * General-purpose "waiting on a response" indicator with a rotating set of
 * playful status lines. Pass `label` to override with a specific, more
 * informative message (e.g. while a Meta API tool call is running) instead
 * of the rotating messages.
 */
export default function LoadingIndicator({ label }: { label?: string }) {
  const [index, setIndex] = useState(() => Math.floor(Math.random() * WAITING_MESSAGES.length));

  useEffect(() => {
    if (label) return;
    const id = setInterval(() => {
      setIndex((prev) => (prev + 1) % WAITING_MESSAGES.length);
    }, ROTATE_INTERVAL_MS);
    return () => clearInterval(id);
  }, [label]);

  return (
    <span className="animate-pulse-fade inline-flex items-center gap-1">
      {label ?? WAITING_MESSAGES[index]}
    </span>
  );
}
