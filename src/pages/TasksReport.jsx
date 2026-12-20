import React, { useState, useMemo } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { useData } from '../contexts/DataContext';
import { getTodayVN } from '../utils/vnDate';
import PrivateAttachmentPreview from '../components/PrivateAttachmentPreview';

const PRIORITY_STYLES = {
  URGENT: {
    label: 'Khẩn cấp',
    badge: 'bg-red-50 text-red-700 border-red-200',
  },
  HIGH: {
    label: 'Quan trọng',
    badge: 'bg-amber-50 text-amber-700 border-amber-200',
  },
  MEDIUM: {
    label: 'Định kỳ',
    badge: 'bg-gray-100 text-gray-700 border-gray-200',
  },
  NORMAL: {
    label: 'Định kỳ',
    badge: 'bg-gray-100 text-gray-700 border-gray-200',
  },
  LOW: {
    label: 'Thấp',
    badge: 'bg-slate-50 text-slate-600 border-slate-200',
  },
};

const TASK_STATUS_STYLES = {
  TODO: {
    label: 'Chờ nhận việc',
    badge: 'bg-amber-50 text-amber-700 border-amber-200',
    dot: 'bg-amber-500',
  },
  IN_PROGRESS: {
    label: 'Đang thực hiện',
    badge: 'bg-[var(--teal-soft)] text-[var(--teal)] border-[var(--teal)]/30',
    dot: 'bg-[var(--teal)]',
  },
  DONE: {
    label: 'Đã hoàn thành',
    badge: 'bg-green-50 text-green-700 border-green-200',
    dot: 'bg-green-500',
  },
  COMPLETED: {
    label: 'Đã hoàn thành',
    badge: 'bg-green-50 text-green-700 border-green-200',
    dot: 'bg-green-500',
  },
  CANCELLED: {
    label: 'Đã hủy',
    badge: 'bg-slate-100 text-slate-500 border-slate-200',
    dot: 'bg-slate-400',
  },
};

export default function TasksReport({ searchQuery = '' }) {
  const { userProfile } = useAuth();
  const { tasks, staffList, stations, createTask, updateTaskReport } = useData();

  const [statusFilter, setStatusFilter] = useState('ALL');
  const [priorityFilter, setPriorityFilter] = useState('ALL');
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [selectedTask, setSelectedTask] = useState(null);
  const [reportNote, setReportNote] = useState('');
  const [evidenceFile, setEvidenceFile] = useState(null);

  const [newForm, setNewForm] = useState({
    title: '',
    description: '',
    assigned_to_email: staffList?.[0]?.email || staffList?.[0]?.work_email || '',
    station_id: stations?.[0]?.id || '',
    priority: 'HIGH',
    due_date: getTodayVN(),
  });

  const canAssignTask =
    userProfile.role_code === 'DIRECTOR' || userProfile.role_code === 'ACCOUNTANT';

  const isTaskDone = (st) => st === 'DONE' || st === 'COMPLETED';

  const filteredTasks = useMemo(() => {
    return (Array.isArray(tasks) ? tasks : []).filter((t) => {
      if (statusFilter === 'COMPLETED') {
        if (!isTaskDone(t.status)) return false;
      } else if (statusFilter !== 'ALL' && t.status !== statusFilter) {
        return false;
      }
      if (priorityFilter === 'NORMAL') {
        if (t.priority !== 'NORMAL' && t.priority !== 'MEDIUM') return false;
      } else if (priorityFilter !== 'ALL' && t.priority !== priorityFilter) {
        return false;
      }

      const q = String(searchQuery || '').trim().toLowerCase();
      if (q) {
        const matchCode = String(t.task_code || '').toLowerCase().includes(q);
        const matchTitle = String(t.title || '').toLowerCase().includes(q);
        const matchAssignee = String(t.assigned_to_name || '').toLowerCase().includes(q);
        const matchStation = String(t.station_name || '').toLowerCase().includes(q);
        if (!matchCode && !matchTitle && !matchAssignee && !matchStation) return false;
      }
      return true;
    });
  }, [tasks, statusFilter, priorityFilter, searchQuery]);

  const handleCreateSubmit = async (e) => {
    e.preventDefault();
    if (!newForm.title.trim()) return;
    await createTask(newForm);
    setShowCreateModal(false);
    setNewForm({
      title: '',
      description: '',
      assigned_to_email: staffList?.[0]?.email || staffList?.[0]?.work_email || '',
      station_id: stations?.[0]?.id || '',
      priority: 'HIGH',
      due_date: getTodayVN(),
    });
  };

  const handleReportSubmit = async (e) => {
    e.preventDefault();
    if (!selectedTask) return;
    await updateTaskReport(selectedTask.id, 'DONE', reportNote, evidenceFile);
    setSelectedTask(null);
    setReportNote('');
    setEvidenceFile(null);
  };

  return (
    <div>
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between mb-4 gap-3">
        <h1 className="text-xl sm:text-2xl font-bold text-gray-900">Giao Việc Hiện Trường</h1>
        {canAssignTask && (
          <button
            onClick={() => setShowCreateModal(true)}
            className="px-4 py-2 bg-[var(--teal)] text-white rounded-lg text-xs font-semibold hover:bg-[var(--teal)] transition-colors flex items-center gap-2 self-start sm:self-auto"
          >
            <i className="ph ph-plus text-base"></i> + Giao việc
          </button>
        )}
      </div>

      {/* 4 Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mb-4">
        <div className="bg-white rounded-[var(--radius-md)] p-5 border border-gray-100">
          <p className="text-xs font-medium text-gray-500 ">Tổng Đầu Việc</p>
          <p className="text-2xl font-bold text-gray-900 mt-1">{tasks.length} việc</p>
          <p className="text-xs text-gray-400 mt-1">Theo phân quyền hiện tại</p>
        </div>

        <div className="bg-white rounded-[var(--radius-md)] p-5 border border-gray-100">
          <p className="text-xs font-medium text-amber-600 ">Chờ Nhận Việc</p>
          <p className="text-2xl font-bold text-gray-900 mt-1">
            {tasks.filter((t) => t.status === 'TODO').length} việc
          </p>
          <p className="text-xs text-amber-600 mt-1">Cần xác nhận triển khai</p>
        </div>

        <div className="bg-white rounded-[var(--radius-md)] p-5 border border-gray-100">
          <p className="text-xs font-medium text-[var(--teal)] ">Đang Thực Hiện</p>
          <p className="text-2xl font-bold text-gray-900 mt-1">
            {tasks.filter((t) => t.status === 'IN_PROGRESS').length} việc
          </p>
          <p className="text-xs text-[var(--teal)] mt-1">Đang xử lý tại trạm / bộ phận</p>
        </div>

        <div className="bg-white rounded-[var(--radius-md)] p-5 border border-gray-100">
          <p className="text-xs font-medium text-green-600 ">Đã Hoàn Thành</p>
          <p className="text-2xl font-bold text-green-600 mt-1">
            {tasks.filter((t) => isTaskDone(t.status)).length} việc
          </p>
          <p className="text-xs text-gray-400 mt-1">Đã có báo cáo & nghiệm thu</p>
        </div>
      </div>

      {/* Filter Bar */}
      <div className="bg-white border border-gray-100 rounded-[var(--radius-md)] p-4 mb-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex flex-wrap gap-1.5">
          {[
            { id: 'ALL', label: 'Tất cả' },
            { id: 'TODO', label: 'Chờ nhận việc' },
            { id: 'IN_PROGRESS', label: 'Đang thực hiện' },
            { id: 'COMPLETED', label: 'Đã hoàn thành' },
          ].map((tab) => (
            <button
              key={tab.id}
              onClick={() => setStatusFilter(tab.id)}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${
                statusFilter === tab.id
                  ? 'bg-[var(--teal)] text-white'
                  : 'bg-gray-50 text-gray-600 hover:bg-gray-100'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2">
          <span className="text-xs text-gray-500">Mức độ ưu tiên:</span>
          <select
            value={priorityFilter}
            onChange={(e) => setPriorityFilter(e.target.value)}
            className="bg-gray-50 border border-gray-200 rounded-lg px-3 py-1.5 text-xs font-medium text-gray-700 focus:outline-none"
          >
            <option value="ALL">Tất cả mức độ</option>
            <option value="URGENT">Khẩn cấp</option>
            <option value="HIGH">Quan trọng</option>
            <option value="NORMAL">Định kỳ</option>
          </select>
        </div>
      </div>

      {/* Tasks Table */}
      <div className="bg-white border border-gray-100 rounded-[var(--radius-md)] overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-gray-50 text-xs text-gray-500  tracking-wider border-b border-gray-100">
                <th className="px-6 py-3.5 font-medium">Mã CV / Ưu tiên</th>
                <th className="px-6 py-3.5 font-medium">Nội dung công việc & Báo cáo</th>
                <th className="px-6 py-3.5 font-medium">Người thực hiện</th>
                <th className="px-6 py-3.5 font-medium">Hạn hoàn thành</th>
                <th className="px-6 py-3.5 font-medium">Trạng thái</th>
                <th className="px-6 py-3.5 font-medium text-right">Thao tác</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 text-sm">
              {filteredTasks.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-6 py-10 text-center text-gray-400">
                    Không có công việc nào trong bộ lọc hiện tại.
                  </td>
                </tr>
              ) : (
                filteredTasks.map((t) => {
                  const prio = PRIORITY_STYLES[t.priority] || PRIORITY_STYLES.NORMAL;
                  const st = TASK_STATUS_STYLES[t.status] || TASK_STATUS_STYLES.TODO;

                  return (
                    <tr key={t.id} className="hover:bg-gray-50 transition-colors">
                      <td className="px-6 py-4 whitespace-nowrap">
                        <div className="font-semibold text-gray-900">{t.task_code}</div>
                        <span
                          className={`inline-block mt-1 px-2 py-0.5 rounded text-[11px] font-semibold border ${prio.badge}`}
                        >
                          {prio.label}
                        </span>
                      </td>

                      <td className="px-6 py-4">
                        <div className="font-medium text-gray-900">{t.title}</div>
                        <div className="text-xs text-gray-500 mt-0.5">{t.description}</div>
                        {t.report_note && (
                          <div className="mt-2 p-2 rounded-lg bg-gray-50 border border-gray-100 text-xs text-gray-700">
                            <span className="font-semibold text-[var(--teal)]">Báo cáo kết quả: </span>
                            {t.report_note}
                            {t.evidence_file_name && !t.completion_photo_path && (
                              <span className="ml-2 inline-flex items-center gap-1 text-[var(--teal)] font-medium">
                                <i className="ph ph-paperclip"></i> {t.evidence_file_name}
                              </span>
                            )}
                            {(t.completion_photo_path || t.attachment_path) && (
                              <div className="mt-1.5">
                                <PrivateAttachmentPreview
                                  storagePath={t.completion_photo_path || t.attachment_path}
                                  label="Xem ảnh minh chứng"
                                  compact
                                />
                              </div>
                            )}
                          </div>
                        )}
                      </td>

                      <td className="px-6 py-4 whitespace-nowrap">
                        <div className="font-medium text-gray-900">{t.assigned_to_name}</div>
                        <div className="text-xs text-gray-500">{t.station_name}</div>
                        <div className="text-[11px] text-gray-400">Giao bởi: {t.assigned_by_name}</div>
                      </td>

                      <td className="px-6 py-4 whitespace-nowrap text-xs font-medium text-gray-700">
                        {t.due_date}
                      </td>

                      <td className="px-6 py-4 whitespace-nowrap">
                        <span
                          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium border ${st.badge}`}
                        >
                          <span className={`w-1.5 h-1.5 rounded-full ${st.dot}`}></span>
                          {st.label}
                        </span>
                      </td>

                      <td className="px-6 py-4 whitespace-nowrap text-right">
                        <div className="flex items-center justify-end gap-2">
                          {t.status === 'TODO' && (
                            <button
                              onClick={() =>
                                updateTaskReport(
                                  t.id,
                                  'IN_PROGRESS',
                                  'Đã tiếp nhận đầu việc và bắt đầu triển khai.'
                                )
                              }
                              className="px-2.5 py-1.5 bg-[var(--teal-soft)] text-[var(--teal)] hover:bg-[var(--teal-soft)] rounded-lg text-xs font-semibold"
                            >
                              Nhận việc
                            </button>
                          )}

                          {!isTaskDone(t.status) ? (
                            <button
                              onClick={() => {
                                setSelectedTask(t);
                                setReportNote(t.report_note || '');
                              }}
                              className="px-3 py-1.5 bg-[var(--teal)] text-white hover:bg-[var(--teal)] rounded-lg text-xs font-semibold"
                            >
                              Báo cáo hoàn thành
                            </button>
                          ) : (
                            <button
                              onClick={() => {
                                setSelectedTask(t);
                                setReportNote(t.report_note || '');
                              }}
                              className="text-gray-500 hover:text-gray-900 text-xs font-medium"
                            >
                              Chi tiết
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* MODAL 1: GIAO VIỆC MỚI (DÀNH CHO PHÓ GĐ & KẾ TOÁN) */}
      {showCreateModal && (
        <div className="fixed inset-0 bg-gray-900 bg-opacity-40 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-[var(--radius-md)] max-w-lg w-full border border-gray-100 overflow-hidden">
            <div className="px-6 py-4 border-b border-gray-100 flex items-center justify-between">
              <div>
                <h3 className="text-base font-bold text-gray-900">Giao Việc Nội Bộ Mới</h3>
                <p className="text-xs text-gray-500">Người giao: {userProfile.full_name}</p>
              </div>
              <button onClick={() => setShowCreateModal(false)} className="text-gray-400">
                <i className="ph ph-x text-xl"></i>
              </button>
            </div>

            <form onSubmit={handleCreateSubmit} className="p-6 space-y-4 text-sm">
              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1">
                  Tiêu đề công việc *
                </label>
                <input
                  type="text"
                  required
                  value={newForm.title}
                  onChange={(e) => setNewForm({ ...newForm, title: e.target.value })}
                  placeholder="VD: Kiểm tra định kỳ bình PCCC & vệ sinh đảo bơm..."
                  className="w-full px-3 py-2 border border-gray-200 rounded-lg"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-gray-700 mb-1">
                    Giao cho nhân sự *
                  </label>
                  <select
                    value={newForm.assigned_to_email}
                    onChange={(e) => {
                      const staff = staffList.find((s) => s.email === e.target.value);
                      setNewForm({
                        ...newForm,
                        assigned_to_email: e.target.value,
                        station_id: staff?.station_id || '',
                      });
                    }}
                    className="w-full px-3 py-2 border border-gray-200 rounded-lg text-xs font-medium"
                  >
                    {staffList
                      .filter((s) => s.is_payroll)
                      .map((s) => (
                        <option key={s.id} value={s.email}>
                          {s.full_name} ({s.role_name})
                        </option>
                      ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-gray-700 mb-1">
                    Trạm xăng / Bộ phận
                  </label>
                  <select
                    value={newForm.station_id}
                    onChange={(e) => setNewForm({ ...newForm, station_id: e.target.value })}
                    className="w-full px-3 py-2 border border-gray-200 rounded-lg text-xs font-medium"
                  >
                    <option value="">Khối Văn Phòng / Kinh Doanh</option>
                    {stations.map((st) => (
                      <option key={st.id} value={st.id}>
                        {st.station_code} - {st.station_name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-gray-700 mb-1">
                    Mức độ ưu tiên
                  </label>
                  <select
                    value={newForm.priority}
                    onChange={(e) => setNewForm({ ...newForm, priority: e.target.value })}
                    className="w-full px-3 py-2 border border-gray-200 rounded-lg text-xs font-medium"
                  >
                    <option value="URGENT">Khẩn cấp (Xử lý ngay)</option>
                    <option value="HIGH">Quan trọng</option>
                    <option value="NORMAL">Định kỳ</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-gray-700 mb-1">
                    Hạn chót hoàn thành *
                  </label>
                  <input
                    type="date"
                    required
                    value={newForm.due_date}
                    onChange={(e) => setNewForm({ ...newForm, due_date: e.target.value })}
                    className="w-full px-3 py-2 border border-gray-200 rounded-lg text-xs"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1">
                  Hướng dẫn / Yêu cầu nghiệm thu chi tiết *
                </label>
                <textarea
                  rows={3}
                  required
                  value={newForm.description}
                  onChange={(e) => setNewForm({ ...newForm, description: e.target.value })}
                  placeholder="Mô tả rõ yêu cầu công việc và loại hình ảnh/chứng từ cần chụp gửi lên..."
                  className="w-full px-3 py-2 border border-gray-200 rounded-lg"
                />
              </div>

              <div className="pt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowCreateModal(false)}
                  className="px-4 py-2 border border-gray-200 rounded-lg text-xs font-medium"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 bg-[var(--teal)] text-white rounded-lg text-xs font-semibold hover:bg-[var(--teal)] flex items-center gap-1.5"
                >
                  <i className="ph ph-bell-ringing"></i> Giao Việc & Thông Báo Nội Bộ
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 2: NỘP BÁO CÁO HOÀN THÀNH & ẢNH NGHIỆM THU */}
      {selectedTask && (
        <div className="fixed inset-0 bg-gray-900 bg-opacity-40 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-[var(--radius-md)] max-w-lg w-full border border-gray-100 overflow-hidden">
            <div className="px-6 py-4 border-b border-gray-100 flex items-center justify-between">
              <div>
                <span className="text-xs font-bold text-[var(--teal)]">{selectedTask.task_code}</span>
                <h3 className="text-base font-bold text-gray-900">{selectedTask.title}</h3>
              </div>
              <button onClick={() => setSelectedTask(null)} className="text-gray-400">
                <i className="ph ph-x text-xl"></i>
              </button>
            </div>

            <form onSubmit={handleReportSubmit} className="p-6 space-y-4 text-sm">
              <div className="bg-gray-50 p-3.5 rounded-lg border border-gray-100 text-xs space-y-1">
                <p>
                  <span className="text-gray-500">Người giao:</span>{' '}
                  <b className="text-gray-900">{selectedTask.assigned_by_name}</b>
                </p>
                <p>
                  <span className="text-gray-500">Người phụ trách:</span>{' '}
                  <b className="text-gray-900">{selectedTask.assigned_to_name}</b> ({selectedTask.station_name})
                </p>
                <p>
                  <span className="text-gray-500">Yêu cầu:</span> {selectedTask.description}
                </p>
              </div>

              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1">
                  Nội dung báo cáo kết quả thực hiện *
                </label>
                <textarea
                  rows={3}
                  required
                  value={reportNote}
                  onChange={(e) => setReportNote(e.target.value)}
                  placeholder="Nhập kết quả xử lý công việc..."
                  className="w-full px-3 py-2 border border-gray-200 rounded-lg"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1">
                  Đính kèm Ảnh chụp nghiệm thu / Biên bản hoàn thành (Lưu bảo mật Private Bucket)
                </label>
                <label className="flex items-center justify-center gap-2 px-4 py-3 border-2 border-dashed border-gray-200 rounded-lg cursor-pointer hover:border-brand-500">
                  <i className="ph ph-camera text-[var(--teal)] text-lg"></i>
                  <span className="text-xs text-gray-600">
                    {evidenceFile
                      ? evidenceFile.name
                      : selectedTask.evidence_file_name || 'Chọn ảnh chụp nghiệm thu hoặc file PDF/Excel'}
                  </span>
                  <input
                    type="file"
                    onChange={(e) => setEvidenceFile(e.target.files?.[0] || null)}
                    className="hidden"
                  />
                </label>
              </div>

              <div className="pt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setSelectedTask(null)}
                  className="px-4 py-2 border border-gray-200 rounded-lg text-xs font-medium"
                >
                  Đóng
                </button>
                {selectedTask.status !== 'COMPLETED' && (
                  <button
                    type="submit"
                    className="px-4 py-2 bg-green-600 text-white rounded-lg text-xs font-semibold hover:bg-green-700 flex items-center gap-1.5"
                  >
                    <i className="ph ph-check-circle"></i> Xác Nhận Hoàn Thành & Gửi Báo Cáo
                  </button>
                )}
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
