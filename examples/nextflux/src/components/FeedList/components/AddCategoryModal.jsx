import SaveFormButtons from "@/components/ui/SaveFormButtons.jsx";
import {
  Input,
  TextField,
  Label,
  FieldError,
  Form,
} from "@heroui/react";
import { useState } from "react";
import { addCategoryModalOpen } from "@/stores/modalStore";
import { useStore } from "@nanostores/react";
import { toast } from "sonner";
import CategoryList from "./CategoryList.jsx";
import { useTranslation } from "react-i18next";
import CustomModal from "@/components/ui/CustomModal.jsx";
import { createCachedCategory } from "@/stores/syncStore.js";

export default function AddCategoryModal() {
  const { t } = useTranslation();
  const $addCategoryModalOpen = useStore(addCategoryModalOpen);
  const [loading, setLoading] = useState(false);
  const [title, setTitle] = useState("");

  const onClose = () => {
    addCategoryModalOpen.set(false);
    setTitle("");
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    try {
      setLoading(true);
      await createCachedCategory(title);
      onClose();
      toast.success(t("common.success"));
    } catch (error) {
      if (error.code !== "ACCOUNT_CHANGED") toast.error(error.message || "添加分类失败，请刷新后重试。");
    } finally {
      setLoading(false);
    }
  };

  return (
    <CustomModal
      open={$addCategoryModalOpen}
      onOpenChange={onClose}
      title={t("sidebar.addCategory")}
      footer={<SaveFormButtons form="add-category-form" loading={loading} onClose={onClose} />}
    >
      <Form
        id="add-category-form"
        className="w-full px-4 pb-4"
        onSubmit={handleSubmit}
      >
        <TextField isRequired name="title" variant="secondary">
          <Label>{t("sidebar.categoryName")}</Label>
          <Input
            placeholder={t("sidebar.categoryNamePlaceholder")}
            value={title}
            onChange={(event) => setTitle(event.target.value)}
          />
          <FieldError>{t("sidebar.categoryNameRequired")}</FieldError>
        </TextField>
      </Form>
      <CategoryList />
    </CustomModal>
  );
}
