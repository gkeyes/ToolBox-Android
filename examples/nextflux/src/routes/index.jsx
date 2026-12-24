import { createHashRouter } from "react-router";
import App from "@/App";
import ArticleList from "@/components/ArticleList/ArticleList";
import LoginPage from "@/pages/LoginPage";
import ErrorPage from "@/pages/ErrorPage";
import SplashScreen from "@/components/SplashScreen";
import ProtectedRoute from "@/components/ProtectedRoute";
const loadBoard = async () => ({ Component: (await import("@/components/Board/BoardPage.jsx")).default });

export const router = createHashRouter(
  [
    {
      path: "/login",
      element: <><LoginPage /><SplashScreen /></>,
      errorElement: <><ErrorPage /><SplashScreen /></>,
    },
    {
      path: "/",
      element: (
        <ProtectedRoute>
          <App />
          <SplashScreen />
        </ProtectedRoute>
      ),
      errorElement: <><ErrorPage /><SplashScreen /></>,
      children: [
        ...["/", "feed/:feedId", "feed/:feedId/article/:articleId", "category/:categoryId",
          "category/:categoryId/article/:articleId", "article/:articleId"].map((path) => ({ path, element: <ArticleList /> })),
        { path: "today", element: <ArticleList today /> },
        { path: "today/article/:articleId", element: <ArticleList today /> },
        { path: "board", lazy: loadBoard },
        { path: "board/article/:articleId", lazy: loadBoard },
      ],
    },
  ],
);
