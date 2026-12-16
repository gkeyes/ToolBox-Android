import { Button, Dropdown, Label } from "@heroui/react";
import {
  FolderPlus,
  Upload,
} from "lucide-react";
import {
  AddFeedIcon as CirclePlus,
  FeedIcon as Rss,
} from "@/components/ui/icons.jsx";
import { addCategoryModalOpen, addFeedModalOpen } from "@/stores/modalStore";
import { useSidebar } from "@/components/ui/sidebar.jsx";
import minifluxAPI from "@/api/miniflux";
import { toast } from "sonner";
import { backgroundSync, requestForegroundPriority } from "@/stores/syncStore";
import { useTranslation } from "react-i18next";

export default function AddFeedButton() {
  const { t } = useTranslation();
  const { isMobile, setOpenMobile } = useSidebar();

  const importFile = async () => {
    requestForegroundPriority();
    try {
      const token = await window.ToolBox.files.open(["text/xml", "application/xml", "text/x-opml", "application/octet-stream"]);
      if (!token) return;
      const bytes = await window.ToolBox.files.read(token.token);
      const xml = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      await minifluxAPI.importOPML({ text: async () => xml });
      toast.success("导入完成，正在后台同步订阅。");
      void backgroundSync().catch(() => {});
    } catch (error) {
      toast.error(error.code === "PERMISSION_DENIED" ? "请先在小工具权限中开启文件读取和网络。" : (error.message || "导入失败，请重试。"));
    }
  };

  return (
    <>
      <Dropdown>
        <Button className="nextflux-toolbar-button" aria-label="添加订阅" size="sm" variant="ghost" isIconOnly>
          <CirclePlus className="size-5 text-muted" />
        </Button>
        <Dropdown.Popover>
          <Dropdown.Menu aria-label="添加订阅"
            onAction={(key) => {
              if (key === "newFeed") {
                addFeedModalOpen.set(true);
                isMobile && setOpenMobile(false);
              }
              if (key === "importOPML") {
                importFile();
                isMobile && setOpenMobile(false);
              }
              if (key === "newCategory") {
                addCategoryModalOpen.set(true);
                isMobile && setOpenMobile(false);
              }
            }}
          >
            <Dropdown.Item id="newFeed" textValue={t("sidebar.addFeed")}>
              <Rss className="size-4 text-muted" />
              <Label>{t("sidebar.addFeed")}</Label>
            </Dropdown.Item>
            <Dropdown.Item id="importOPML" textValue={t("sidebar.importOPML")}>
              <Upload className="size-4 text-muted" />
              <Label>{t("sidebar.importOPML")}</Label>
            </Dropdown.Item>
            <Dropdown.Item
              id="newCategory"
              textValue={t("sidebar.addCategory")}
            >
              <FolderPlus className="size-4 text-muted" />
              <Label>{t("sidebar.addCategory")}</Label>
            </Dropdown.Item>
          </Dropdown.Menu>
        </Dropdown.Popover>
      </Dropdown>
    </>
  );
}
