import React from 'react';

/**
 * ErrorBoundary Component theo chuẩn Industrial Minimalism
 * Bắt mọi lỗi runtime từ root App (AuthProvider/DataProvider) hoặc từng phân hệ,
 * ngăn trắng trang và cung cấp nút Tải lại trang + Sao chép chi tiết lỗi.
 */
export default class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = {
      hasError: false,
      error: null,
      errorInfo: null,
      copied: false,
    };
  }

  static getDerivedStateFromError(error) {
    return {
      hasError: true,
      error,
      copied: false,
    };
  }

  componentDidCatch(error, errorInfo) {
    console.error('[ERP - ErrorBoundary caught error]:', error, errorInfo);
    this.setState({ errorInfo });
  }

  handleReloadPage = () => {
    if (typeof window !== 'undefined') {
      window.location.reload();
    }
  };

  handleRetry = () => {
    this.setState({
      hasError: false,
      error: null,
      errorInfo: null,
      copied: false,
    });
  };

  handleCopyError = async () => {
    const errorMessage =
      this.state.error?.message ||
      (typeof this.state.error === 'string' ? this.state.error : 'Unknown runtime error');
    const stack = this.state.error?.stack || '';
    const componentStack = this.state.errorInfo?.componentStack || '';
    const details = [
      `Error: ${errorMessage}`,
      stack ? `\nStack:\n${stack}` : '',
      componentStack ? `\nComponent Stack:\n${componentStack}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(details);
        this.setState({ copied: true });
        setTimeout(() => this.setState({ copied: false }), 2500);
      }
    } catch {
      // ignore clipboard permission errors
    }
  };

  render() {
    if (this.state.hasError) {
      const errorMessage =
        this.state.error?.message ||
        (typeof this.state.error === 'string' ? this.state.error : 'Lỗi không xác định trong quá trình render');

      return (
        <div className="min-h-screen bg-[#EEF2F1] text-[#12232B] px-4 py-10 flex items-center justify-center">
          <div className="bg-white rounded-lg border border-[#D5DEDC] p-6 sm:p-8 max-w-lg w-full space-y-4">
            <div className="flex items-start gap-3 pb-3 border-b border-[#D5DEDC]">
              <div className="w-10 h-10 rounded-md bg-[#FDE8DD] text-[#D9480F] flex items-center justify-center shrink-0">
                <i className="ph ph-warning-circle text-xl"></i>
              </div>
              <div className="min-w-0">
                <span className="inline-block px-2 py-0.5 rounded bg-[#FDE8DD] text-[#D9480F] text-[11px] font-semibold mb-1">
                  Sự cố hiển thị hệ thống
                </span>
                <h2 className="text-base font-bold text-[#12232B] leading-snug">
                  Ứng dụng gặp lỗi thực thi ngoài dự kiến
                </h2>
                <p className="text-xs text-[#5F7079] mt-0.5 leading-relaxed">
                  Phiên hiển thị tạm ngưng để bảo vệ trạng thái ứng dụng. Vui lòng kiểm tra lại thao tác nhập liệu cuối cùng chưa xác nhận trước khi tải lại trang hoặc sao chép chi tiết lỗi bên dưới.
                </p>
              </div>
            </div>

            <div className="bg-[#EEF2F1] rounded-md border border-[#D5DEDC] p-3 text-left">
              <span className="text-[11px] font-semibold text-[#5F7079] block mb-1">
                Chi tiết lỗi:
              </span>
              <div className="font-mono text-xs text-[#D9480F] break-all max-h-32 overflow-y-auto leading-relaxed">
                {errorMessage}
              </div>
            </div>

            <div className="flex flex-col sm:flex-row items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={this.handleCopyError}
                className="w-full sm:w-auto min-h-[40px] px-3.5 py-2 bg-white hover:bg-[#EEF2F1] border border-[#D5DEDC] text-[#12232B] rounded-md text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
              >
                <i className="ph ph-copy text-sm text-[#5F7079]"></i>
                <span>{this.state.copied ? 'Đã sao chép chi tiết' : 'Sao chép chi tiết lỗi'}</span>
              </button>

              {typeof this.props.onNavigateDashboard === 'function' && (
                <button
                  type="button"
                  onClick={this.handleRetry}
                  className="w-full sm:w-auto min-h-[40px] px-3.5 py-2 bg-[#DCEDEC] hover:bg-[#CDE4E3] text-[#0F5C63] rounded-md text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                >
                  <span>Thử lại phân hệ</span>
                </button>
              )}

              <button
                type="button"
                onClick={this.handleReloadPage}
                className="w-full sm:w-auto min-h-[40px] px-4 py-2 bg-[#0F5C63] hover:bg-[#0B474D] text-white rounded-md text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
              >
                <i className="ph ph-arrows-clockwise text-sm"></i>
                <span>Tải lại trang</span>
              </button>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
