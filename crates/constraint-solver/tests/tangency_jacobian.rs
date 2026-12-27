use constraint_solver::coupled_solver2d::{equation_terms, Equation, EquationKind};
use constraint_solver::{Constraint2d, SolveErrorKind2d};

fn tangent_equation() -> Equation {
    Equation {
        id: "tangent".to_owned(),
        intrinsic: false,
        // Tangency is the established normalized perpendicular relation between
        // the line direction and the arc radial vector center -> contact. The
        // contact is also the line start group, so its derivatives intentionally
        // occur in both vectors and must accumulate in the same matrix columns.
        kind: EquationKind::Legacy(Constraint2d::Perpendicular {
            id: "tangent".to_owned(),
            first_start_group: 0,
            first_end_group: 1,
            second_start_group: 2,
            second_end_group: 0,
        }),
    }
}

#[test]
fn shared_endpoint_tangent_jacobian_matches_finite_differences_across_scales() {
    let equation = tangent_equation();
    let source = [0.9, 1.4, 1.2, 0.7, 0.4, -0.8];

    for scale in [0.01, 1.0, 100.0] {
        let x: Vec<_> = source.iter().map(|value| value * scale).collect();
        let (_, terms) = equation_terms(&equation, &x, 3).unwrap();
        let mut analytic = vec![0.0; x.len()];
        for (column, value) in terms {
            analytic[column] += value;
        }

        for column in 0..x.len() {
            let h = scale * 1e-5;
            let mut plus = x.clone();
            let mut minus = x.clone();
            plus[column] += h;
            minus[column] -= h;
            let numeric = (equation_terms(&equation, &plus, 3).unwrap().0
                - equation_terms(&equation, &minus, 3).unwrap().0)
                / (2.0 * h);
            let tolerance = 1e-6 * (1.0 + numeric.abs());
            assert!(
                (analytic[column] - numeric).abs() <= tolerance,
                "scale {scale} column {column}: analytic={} numeric={numeric}",
                analytic[column]
            );
        }
    }
}

#[test]
fn tangent_residual_is_dimensionless_under_uniform_scale() {
    let equation = tangent_equation();
    let source = [0.9, 1.4, 1.2, 0.7, 0.4, -0.8];
    let expected = equation_terms(&equation, &source, 3).unwrap().0;

    for scale in [0.01, 7.0, 100.0] {
        let scaled: Vec<_> = source.iter().map(|value| value * scale).collect();
        let actual = equation_terms(&equation, &scaled, 3).unwrap().0;
        assert!((actual - expected).abs() <= 1e-12, "scale {scale}");
    }
}

#[test]
fn tangent_reports_typed_degeneracy_for_collapsed_vectors() {
    let equation = tangent_equation();

    let collapsed_line = [1.0, 0.0, 1.0, 0.0, 0.0, -1.0];
    let error = equation_terms(&equation, &collapsed_line, 3).unwrap_err();
    assert_eq!(error.kind, SolveErrorKind2d::Degenerate);
    assert_eq!(error.constraint_id.as_deref(), Some("tangent"));

    let collapsed_contact = [0.0, 0.0, 1.0, 1.0, 0.0, 0.0];
    let error = equation_terms(&equation, &collapsed_contact, 3).unwrap_err();
    assert_eq!(error.kind, SolveErrorKind2d::Degenerate);
    assert_eq!(error.constraint_id.as_deref(), Some("tangent"));
}
