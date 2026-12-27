import { useEffect, useState } from "react";
import { windowClassForWidth } from "@/design/window.mjs";

// 返回 "compact" | "medium" | "expanded"（DESIGN_SPEC §2.8）。
// 懒初始化避免每次渲染读取 innerWidth；resize 只在窗口类变化时更新状态，
// 避免拖动窗口时每个像素都触发重渲染。
export function useWindowClass() {
  const [windowClass, setWindowClass] = useState(() => windowClassForWidth(window.innerWidth));

  useEffect(() => {
    const handleResize = () => {
      const next = windowClassForWidth(window.innerWidth);
      setWindowClass((prev) => (prev === next ? prev : next));
    };

    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, []);

  return windowClass;
}

export default useWindowClass;
