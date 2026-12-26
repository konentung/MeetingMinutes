/** 匯入錄音時可以直接顯示給使用者的錯誤；status 是要回的 HTTP 狀態碼 */
export class ImportError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
